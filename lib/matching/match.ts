/**
 * Pairwise matching of PlatformPosts by dHash similarity.
 *
 * Compares hashes across different ConnectedAccounts belonging to the
 * same user. When two posts match (Hamming distance ≤ threshold), they
 * are grouped into a UnifiedVideo.
 */
import { prisma } from "@/lib/prisma";
import {
  hammingDistance,
  isConcurrentLinkConflict,
  MATCH_THRESHOLD,
} from "./utils";
import { fitsOneDeal } from "./deal-rule";
import {
  findBrandLockGroupConflict,
  isBrandLockedOverride,
} from "@/lib/override-source";

interface MatchResult {
  groupsCreated: number;
  linksCreated: number;
  groupsMerged: number;
}

/**
 * The pay-relevant flags every matcher must read to enforce the brand-lock
 * money-safety rule: an auto-matcher must never SKIP-less combine a brand-locked
 * video with a dirty (irrelevant / excluded / self-overridden) sibling — group
 * pay is `.some()`, so the merge would silently zero or shadow the brand's
 * amount. See findBrandLockGroupConflict.
 */
const BRAND_LOCK_FLAG_SELECT = {
  manualEarningsOverride: true,
  overrideSource: true,
  // Reason lets findBrandLockGroupConflict tell two distinct brand decisions
  // that share an amount apart from replicas of one propagated decision.
  overrideReason: true,
  markedIrrelevantAt: true,
  excludeFromEarnings: true,
} as const;

/**
 * Run pairwise matching for all hashed PlatformPosts of a user.
 */
export async function matchByHash(userId: string): Promise<MatchResult> {
  // ── Load hashes WITHOUT ever loading a REQUIRED relation ──────────────────
  //
  // This used to be one `platformPostHash.findMany` that selected the REQUIRED
  // `platformPost` relation (and, nested inside it, the REQUIRED
  // `connectedAccount`). Prisma resolves relations in a SEPARATE round-trip
  // from the parent rows, and when a required relation's row disappears
  // between the two it does not return null — it THROWS:
  //
  //   Invalid `prisma.platformPostHash.findMany()` invocation in
  //   /app/lib/matching/match.ts:43:48
  //   Inconsistent query result: Field platformPost is required to return
  //   data, got `null` instead.
  //
  // which is the production failure (job `match-after-oauth`, 2026-07-18) that
  // aborted the whole match run. It is a RACE, not corrupt data: a read-only
  // check against production on 2026-07-26 found ZERO orphaned
  // PlatformPostHash rows. `match-after-oauth` runs moments after an OAuth
  // connect/reconnect, exactly when ConnectedAccount rows (and their
  // cascade-deleted PlatformPost + PlatformPostHash children) are churning.
  //
  // Retrying would not fix it — the query itself is the defect. So the loads
  // are restructured to touch only OPTIONAL relations, for which Prisma
  // returns null and lets us skip the row:
  //   1. accounts   — fetched directly, no relation load at all.
  //   2. posts      — filtered by accountId; `hash` and `unifiedVideoLink` are
  //                   both optional (`PlatformPostHash?` / `UnifiedVideoLink?`).
  // The in-memory join then rebuilds the exact same shape the pairwise loop
  // below already expects, so no downstream logic changes.
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId },
    select: { id: true, platform: true, campaignId: true },
  });
  if (accounts.length === 0) {
    return { groupsCreated: 0, linksCreated: 0, groupsMerged: 0 };
  }
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const postRows = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accounts.map((a) => a.id) },
      // Only fuzzy-match EXTERNAL/scraped posts. A post Ripple published
      // (scheduledPostTargetId set, or — for PFM — back-linked to its
      // PostTarget at feed-sync) is grouped DETERMINISTICALLY by
      // linkFromScheduledPosts, so the hash matcher must never touch it
      // (it would mis-group or split the legs before the deterministic
      // linker runs). The user's rule: matching algorithm only for posts
      // NOT posted through Ripple.
      scheduledPostTargetId: null,
      hash: { is: { hashFailed: false, hashValue: { not: "" } } },
    },
    select: {
      id: true,
      platform: true,
      facebookCrosspostTargetId: true,
      connectedAccountId: true,
      unifiedVideoLink: {
        select: {
          id: true,
          unifiedVideoId: true,
          manualOverride: true,
        },
      },
      // Money-safety (F3): a brand-locked post must never auto-group with a
      // dirty sibling, and a dirty post must never auto-group into a
      // brand-locked group.
      ...BRAND_LOCK_FLAG_SELECT,
      hash: { select: { id: true, hashValue: true } },
    },
  });

  const hashes = postRows.flatMap(({ hash, ...post }) => {
    const account = accountById.get(post.connectedAccountId);
    if (post.facebookCrosspostTargetId || (post.platform === "FACEBOOK" && account?.platform === "INSTAGRAM")) return [];
    // `hash` is null only if the row was deleted between the two round-trips
    // (the `hash: { is: … }` filter above already required one to exist) —
    // the very race that used to throw. Skipping is correct: a post with no
    // hash cannot participate in hash matching.
    if (!hash || !account) return [];
    return [
      {
        id: hash.id,
        platformPostId: post.id,
        hashValue: hash.hashValue,
        platformPost: {
          ...post,
          connectedAccount: {
            platform: post.platform ?? account.platform,
            campaignId: account.campaignId,
          },
        },
      },
    ];
  });

  // Load match exclusions for this user
  const exclusions = await prisma.matchExclusion.findMany({
    where: { userId },
    select: { platformPostIdA: true, platformPostIdB: true },
  });

  const excludedPairs = new Set(
    exclusions.map((e) => pairKey(e.platformPostIdA, e.platformPostIdB))
  );

  let groupsCreated = 0;
  let linksCreated = 0;
  let groupsMerged = 0;

  // Compare all pairs — O(n^2) but fine for <1000 videos per user
  for (let i = 0; i < hashes.length; i++) {
    for (let j = i + 1; j < hashes.length; j++) {
      const a = hashes[i];
      const b = hashes[j];

      // Skip same account (we're looking for cross-platform duplicates)
      if (
        a.platformPost.connectedAccountId ===
        b.platformPost.connectedAccountId
      ) {
        continue;
      }

      // Skip same platform — groups hold at most one post per platform
      if (
        a.platformPost.platform ===
        b.platformPost.platform
      ) {
        continue;
      }

      // Skip pairs on two DIFFERENT deals, even if their thumbnail hashes
      // collide (deal-rule.ts). No deal fits with any deal and with no deal:
      // a no-deal copy never reaches pay.
      const campA = a.platformPost.connectedAccount.campaignId;
      const campB = b.platformPost.connectedAccount.campaignId;
      if (!fitsOneDeal([campA, campB])) {
        continue;
      }

      // Check if this pair is excluded by user
      if (excludedPairs.has(pairKey(a.platformPostId, b.platformPostId))) {
        continue;
      }

      // Check Hamming distance
      const dist = hammingDistance(a.hashValue, b.hashValue);
      if (dist > MATCH_THRESHOLD) continue;

      // Both have manual override — don't touch
      const linkA = a.platformPost.unifiedVideoLink;
      const linkB = b.platformPost.unifiedVideoLink;
      if (linkA?.manualOverride || linkB?.manualOverride) continue;

      // Already in the same group
      if (
        linkA &&
        linkB &&
        linkA.unifiedVideoId === linkB.unifiedVideoId
      ) {
        continue;
      }

      // Both already in DIFFERENT persisted groups → attempt a cross-group
      // MERGE (the persisted-group analogue of caption-match phase-2's
      // in-memory merge). Without this, hash pairing can strand two
      // 2-platform groups for the same video (e.g. IG+TikTok and
      // YouTube+Facebook) forever: the worker runs the hash matcher BEFORE
      // the caption matcher, and caption phase-2 only sees unlinked posts,
      // so nothing downstream ever reunifies the two halves.
      if (linkA && linkB) {
        const keepGroupId = linkA.unifiedVideoId;
        const mergeGroupId = linkB.unifiedVideoId;
        const merged = await mergeGroupsUnderLock({
          userId,
          keepGroupId,
          mergeGroupId,
          pairPostIdKeep: a.platformPostId,
          pairPostIdMerge: b.platformPostId,
          excludedPairs,
        });
        if (merged) {
          // Repoint every in-memory link that referenced the absorbed group
          // so later pairs in this O(n²) scan see the new membership and hit
          // the "already in the same group" branch instead of re-attempting
          // a merge against a group row that no longer exists.
          for (const h of hashes) {
            const link = h.platformPost.unifiedVideoLink;
            if (link && link.unifiedVideoId === mergeGroupId) {
              h.platformPost.unifiedVideoLink = {
                ...link,
                unifiedVideoId: keepGroupId,
              };
            }
          }
          groupsMerged++;
        }
        continue;
      }

      // One in a group, the other free → add the free post to that group,
      // but only if (a) the group isn't already full (max 4 — one post per
      // IG / TikTok / YouTube / FB), (b) the free post's platform isn't already
      // represented, and (c) the free post has no manual-unmatch exclusion
      // against ANY current member. Without the platform check a free IG
      // post could be added to a group that already has an IG post (e.g.
      // via matching the group's YouTube member), producing two Instagrams.
      // Without the exclusion check, a post the user manually unmatched
      // from a group member would silently re-join via a different member.
      if (linkA && !linkB) {
        const canAdd = await groupAcceptsPlatform(
          linkA.unifiedVideoId,
          b.platformPost.platform,
          campB,
        );
        if (!canAdd) continue;
        const blocked = await groupHasExclusion(
          linkA.unifiedVideoId,
          b.platformPostId,
          excludedPairs,
        );
        if (blocked) continue;
        // Money-safety (F3): don't add b into linkA's group if the resulting
        // group would pair a brand-locked member with a dirty one. Fetch the
        // group's current member flags and test the union with b.
        const membersA = await prisma.platformPost.findMany({
          where: { unifiedVideoLink: { unifiedVideoId: linkA.unifiedVideoId } },
          select: BRAND_LOCK_FLAG_SELECT,
        });
        if (findBrandLockGroupConflict([...membersA, b.platformPost])) {
          console.log(
            `[Matching] Skipped brand-lock-unsafe add of ${b.platformPostId} ` +
              `into group ${linkA.unifiedVideoId}`,
          );
          continue;
        }
        if (!(await addToGroup(linkA.unifiedVideoId, b.platformPostId))) {
          continue;
        }
        b.platformPost.unifiedVideoLink = {
          id: "",
          unifiedVideoId: linkA.unifiedVideoId,
          manualOverride: false,
        };
        linksCreated++;
        continue;
      }

      if (!linkA && linkB) {
        const canAdd = await groupAcceptsPlatform(
          linkB.unifiedVideoId,
          a.platformPost.platform,
          campA,
        );
        if (!canAdd) continue;
        const blocked = await groupHasExclusion(
          linkB.unifiedVideoId,
          a.platformPostId,
          excludedPairs,
        );
        if (blocked) continue;
        // Money-safety (F3): mirror the branch above for a joining linkB's group.
        const membersB = await prisma.platformPost.findMany({
          where: { unifiedVideoLink: { unifiedVideoId: linkB.unifiedVideoId } },
          select: BRAND_LOCK_FLAG_SELECT,
        });
        if (findBrandLockGroupConflict([...membersB, a.platformPost])) {
          console.log(
            `[Matching] Skipped brand-lock-unsafe add of ${a.platformPostId} ` +
              `into group ${linkB.unifiedVideoId}`,
          );
          continue;
        }
        if (!(await addToGroup(linkB.unifiedVideoId, a.platformPostId))) {
          continue;
        }
        a.platformPost.unifiedVideoLink = {
          id: "",
          unifiedVideoId: linkB.unifiedVideoId,
          manualOverride: false,
        };
        linksCreated++;
        continue;
      }

      // Money-safety (F3): never create a new group that pairs a brand-locked
      // post with a dirty one (both flag sets are on the scanned posts).
      if (findBrandLockGroupConflict([a.platformPost, b.platformPost])) {
        console.log(
          `[Matching] Skipped brand-lock-unsafe new group for ` +
            `${a.platformPostId} + ${b.platformPostId}`,
        );
        continue;
      }

      // Neither in a group → create new UnifiedVideo
      let group;
      try {
        group = await prisma.unifiedVideo.create({
          data: {
            userId,
            links: {
              create: [
                { platformPostId: a.platformPostId },
                { platformPostId: b.platformPostId },
              ],
            },
          },
          include: { links: true },
        });
      } catch (err) {
        // A concurrent pass linked a or b first; the atomic create wrote
        // nothing. Skip this pair and keep scanning.
        if (!isConcurrentLinkConflict(err)) throw err;
        console.log(
          `[Matching] Skipped hash pair, a concurrent pass linked it first: ` +
            `${a.platformPostId} + ${b.platformPostId}`,
        );
        continue;
      }

      a.platformPost.unifiedVideoLink = {
        id: group.links[0].id,
        unifiedVideoId: group.id,
        manualOverride: false,
      };
      b.platformPost.unifiedVideoLink = {
        id: group.links[1].id,
        unifiedVideoId: group.id,
        manualOverride: false,
      };
      groupsCreated++;
      linksCreated += 2;
    }
  }

  console.log(
    `[Matching] Pairwise complete: ${groupsCreated} groups created, ${linksCreated} links, ${groupsMerged} merges`
  );
  return { groupsCreated, linksCreated, groupsMerged };
}

/** Canonical pair key for exclusion lookup (sorted so order doesn't matter). */
function pairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}:${idB}` : `${idB}:${idA}`;
}

/**
 * Merge two PERSISTED UnifiedVideo groups when a hash pair lands on posts in
 * two different groups — the persisted-group analogue of caption-match
 * phase-2's in-memory merge. Returns true when the merge committed, false
 * when any invariant vetoed it (the caller then leaves both groups alone).
 *
 * The merge is only legal when ALL of these hold — the same rules every
 * matcher enforces, re-verified UNDER the row locks because membership may
 * have changed between the matcher's snapshot read and the lock:
 *   - both groups still exist and belong to `userId`,
 *   - the hash-matched pair still sits in its respective group (if either
 *     post was unlinked/moved concurrently, the hash evidence no longer
 *     connects these two groups),
 *   - NO link in either group is manualOverride — auto-matchers never modify
 *     a manually-curated link, and a merge rewrites every link row of the
 *     absorbed group while restructuring the surviving one, so a curated
 *     link on EITHER side vetoes the whole merge (also keeps the outcome
 *     independent of which side happens to survive),
 *   - platform sets are disjoint and the union stays ≤ 4 (one post per
 *     IG / TikTok / YouTube / Facebook),
 *   - the members of BOTH groups fit ONE deal: at most one distinct non-null
 *     campaignId across the union (deal-rule.ts). No-deal members fit any
 *     deal; two different deals never merge — the same rule as every matcher,
 *   - no manual-unmatch MatchExclusion exists between any cross-group pair
 *     (a merge co-groups every cross pair, including pairs never directly
 *     hash-compared — an unmatched pair must never silently reunite).
 *
 * Locking: both UnifiedVideo rows are taken with SELECT ... FOR UPDATE in
 * STABLE sorted-id order — the same discipline as the manual add-link and
 * mark-irrelevant routes (single-group locks) and the brand create route
 * (sorted candidate locks) — so concurrent merges, links and flag sweeps
 * serialize instead of deadlocking.
 *
 * "Mark Irrelevant" union semantics: the flag is group-wide. If EITHER group
 * has a flagged member, the EARLIEST stamp (markedIrrelevantAt/By) is
 * propagated to all still-unflagged members of the merged group — the same
 * propagation the manual link route performs. Already-flagged members keep
 * their original stamp (stable audit trail).
 */
async function mergeGroupsUnderLock(params: {
  userId: string;
  keepGroupId: string;
  mergeGroupId: string;
  /** The hash-matched post that lives in the surviving group. */
  pairPostIdKeep: string;
  /** The hash-matched post that lives in the absorbed group. */
  pairPostIdMerge: string;
  excludedPairs: Set<string>;
}): Promise<boolean> {
  const {
    userId,
    keepGroupId,
    mergeGroupId,
    pairPostIdKeep,
    pairPostIdMerge,
    excludedPairs,
  } = params;

  return prisma.$transaction(async (tx) => {
    // Lock BOTH group rows in sorted-id order (deadlock-free against a
    // concurrent merge locking the same two groups in the opposite roles,
    // and against the single-group locks of the add-link / mark-irrelevant
    // routes).
    const lockIds = [keepGroupId, mergeGroupId].sort();
    const lockedGroups = await tx.$queryRaw<{ id: string; userId: string }[]>`
      SELECT "id", "userId" FROM "UnifiedVideo"
      WHERE "id" = ANY(${lockIds}) ORDER BY "id" FOR UPDATE
    `;
    // One side dissolved while we waited (concurrent unmatch) → no merge.
    if (lockedGroups.length !== 2) return false;
    // Cross-user groups never merge. The scan is already user-scoped, but
    // the locked group rows are the authority (defense-in-depth).
    if (lockedGroups.some((g) => g.userId !== userId)) return false;

    // Re-read membership UNDER the locks — the matcher's snapshot may be
    // stale (concurrent link / unlink / merge committed since).
    const links = await tx.unifiedVideoLink.findMany({
      where: { unifiedVideoId: { in: [keepGroupId, mergeGroupId] } },
      select: {
        unifiedVideoId: true,
        platformPostId: true,
        manualOverride: true,
        platformPost: {
          select: {
            platform: true,
            markedIrrelevantAt: true,
            markedIrrelevantBy: true,
            // Money-safety (F3): brand-lock veto + spread-exclusion below.
            manualEarningsOverride: true,
            overrideSource: true,
            overrideReason: true,
            excludeFromEarnings: true,
            connectedAccount: { select: { campaignId: true } },
          },
        },
      },
    });
    const keepLinks = links.filter((l) => l.unifiedVideoId === keepGroupId);
    const mergeLinks = links.filter((l) => l.unifiedVideoId === mergeGroupId);

    // The matched pair must still be members of their respective groups.
    if (!keepLinks.some((l) => l.platformPostId === pairPostIdKeep)) {
      return false;
    }
    if (!mergeLinks.some((l) => l.platformPostId === pairPostIdMerge)) {
      return false;
    }

    // A manually-curated link anywhere in either group vetoes the merge.
    if (links.some((l) => l.manualOverride)) return false;

    // Combined cap (≤ 4) and one-post-per-platform (disjoint platform sets —
    // any duplicate platform across the union collapses the Set).
    if (links.length > 4) return false;
    const platforms = new Set(links.map((l) => l.platformPost.platform));
    if (platforms.size !== links.length) return false;

    // At most ONE deal across EVERY member of both groups; no deal fits any.
    if (!fitsOneDeal(links.map((l) => l.platformPost.connectedAccount.campaignId))) {
      return false;
    }

    // Manual-unmatch veto across every cross-group pair.
    for (const keepLink of keepLinks) {
      for (const mergeLink of mergeLinks) {
        if (
          excludedPairs.has(
            pairKey(keepLink.platformPostId, mergeLink.platformPostId)
          )
        ) {
          return false;
        }
      }
    }

    // Money-safety veto (F3): never merge a brand-locked member with a dirty
    // one (irrelevant / excluded / self-override). The combined group's pay is
    // `.some()`, so the merge — and the flag-union spread below — would zero or
    // shadow the brand's amount. A creator can reach this by marking/excluding a
    // standalone repost, then letting the hash matcher merge it into the
    // brand-locked group during normal sync. Skip quietly (system path, no 403).
    if (findBrandLockGroupConflict(links.map((l) => l.platformPost))) {
      console.log(
        `[Matching] Skipped brand-lock-unsafe merge of groups ` +
          `${keepGroupId} + ${mergeGroupId}`,
      );
      return false;
    }

    // Flag union BEFORE repointing: propagate the earliest irrelevant stamp
    // to all still-unflagged members so the merged group is never mixed
    // (a mixed group would let unflagged platforms keep counting in
    // brand-scoped stats). Already-flagged members keep their own stamp.
    let earliestAt: Date | null = null;
    let earliestBy: string | null = null;
    for (const l of links) {
      const at = l.platformPost.markedIrrelevantAt;
      if (at !== null && (earliestAt === null || at < earliestAt)) {
        earliestAt = at;
        earliestBy = l.platformPost.markedIrrelevantBy;
      }
    }
    if (earliestAt !== null) {
      await tx.platformPost.updateMany({
        where: {
          // Defense-in-depth (F3): never stamp an irrelevant mark onto a
          // brand-locked member (the veto above already blocks a locked+dirty
          // merge, so post-veto this only ever excludes a locked member whose
          // OWN irrelevant stamp would otherwise be redundantly rewritten).
          id: {
            in: links
              .filter((l) => !isBrandLockedOverride(l.platformPost))
              .map((l) => l.platformPostId),
          },
          markedIrrelevantAt: null,
        },
        data: {
          markedIrrelevantAt: earliestAt,
          markedIrrelevantBy: earliestBy,
        },
      });
    }

    // Repoint the absorbed group's links, then delete its emptied row.
    await tx.unifiedVideoLink.updateMany({
      where: { unifiedVideoId: mergeGroupId },
      data: { unifiedVideoId: keepGroupId },
    });
    await tx.unifiedVideo.delete({ where: { id: mergeGroupId } });
    return true;
  });
}

/**
 * Whether a UnifiedVideo group can accept a new post of `platform` whose
 * account is on `deal` (campaignId, null = no deal).
 *
 * A group holds at most 4 posts — one Instagram + one TikTok + one
 * YouTube + one Facebook. The group is full at 4 links, and a platform
 * that is already represented can never take a second post. The post plus
 * EVERY member must fit one deal (deal-rule.ts): the matched pair already
 * does, but another member can be on a different deal (an IG on deal A
 * joined via a no-deal TikTok, or a deal rebind), and adding would make the
 * group span two deals.
 */
async function groupAcceptsPlatform(
  groupId: string,
  platform: string,
  deal: string | null
): Promise<boolean> {
  const links = await prisma.unifiedVideoLink.findMany({
    where: { unifiedVideoId: groupId },
    select: {
      platformPost: {
        select: {
          platform: true,
          connectedAccount: { select: { campaignId: true } },
        },
      },
    },
  });
  if (links.length >= 4) return false;
  if (links.some((l) => l.platformPost.platform === platform)) return false;
  return fitsOneDeal([
    deal,
    ...links.map((l) => l.platformPost.connectedAccount.campaignId),
  ]);
}

/**
 * Add a PlatformPost to an existing UnifiedVideo group. Returns false when a
 * concurrent pass won the race (it linked the post, or the group is gone) —
 * the caller skips the pair instead of aborting the whole scan.
 */
async function addToGroup(
  groupId: string,
  platformPostId: string
): Promise<boolean> {
  try {
    await prisma.unifiedVideoLink.create({
      data: {
        unifiedVideoId: groupId,
        platformPostId,
      },
    });
    return true;
  } catch (err) {
    if (!isConcurrentLinkConflict(err)) throw err;
    console.log(
      `[Matching] Skipped hash add of ${platformPostId} into ${groupId}: a concurrent pass got there first`,
    );
    return false;
  }
}

/**
 * Whether `platformPostId` carries a manual-unmatch MatchExclusion against
 * ANY current member of `groupId`.
 *
 * The pairwise scan only ever checks the DIRECT pair (a, b) against the
 * exclusion set. But adding a free post to an existing group joins it to
 * EVERY member of that group — including members it was never directly
 * compared with. If the user manually unmatched the free post from one of
 * those other members, re-adding it here would silently undo that decision.
 * This check makes a manual unmatch permanent regardless of which member
 * the post happens to hash-match against.
 */
async function groupHasExclusion(
  groupId: string,
  platformPostId: string,
  excludedPairs: Set<string>
): Promise<boolean> {
  if (excludedPairs.size === 0) return false;
  const links = await prisma.unifiedVideoLink.findMany({
    where: { unifiedVideoId: groupId },
    select: { platformPostId: true },
  });
  return links.some((l) =>
    excludedPairs.has(pairKey(platformPostId, l.platformPostId))
  );
}
