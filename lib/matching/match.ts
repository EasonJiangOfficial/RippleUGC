/**
 * Pairwise matching of PlatformPosts by dHash similarity.
 *
 * Compares hashes across different ConnectedAccounts belonging to the
 * same user. When two posts match (Hamming distance ≤ threshold), they
 * are grouped into a UnifiedVideo.
 */
import { prisma } from "@/lib/prisma";
import { hammingDistance, MATCH_THRESHOLD } from "./utils";

interface MatchResult {
  groupsCreated: number;
  linksCreated: number;
  groupsMerged: number;
}

/**
 * Run pairwise matching for all hashed PlatformPosts of a user.
 */
export async function matchByHash(userId: string): Promise<MatchResult> {
  // Load all successful hashes with their account info and existing links
  const hashes = await prisma.platformPostHash.findMany({
    where: {
      hashFailed: false,
      hashValue: { not: "" },
      platformPost: {
        connectedAccount: { userId },
        // Only fuzzy-match EXTERNAL/scraped posts. A post Ripple published
        // (scheduledPostTargetId set, or — for PFM — back-linked to its
        // PostTarget at feed-sync) is grouped DETERMINISTICALLY by
        // linkFromScheduledPosts, so the hash matcher must never touch it
        // (it would mis-group or split the legs before the deterministic
        // linker runs). The user's rule: matching algorithm only for posts
        // NOT posted through Ripple.
        scheduledPostTargetId: null,
      },
    },
    select: {
      id: true,
      platformPostId: true,
      hashValue: true,
      platformPost: {
        select: {
          id: true,
          connectedAccountId: true,
          connectedAccount: { select: { platform: true, campaignId: true } },
          unifiedVideoLink: {
            select: {
              id: true,
              unifiedVideoId: true,
              manualOverride: true,
            },
          },
        },
      },
    },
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
        a.platformPost.connectedAccount.platform ===
        b.platformPost.connectedAccount.platform
      ) {
        continue;
      }

      // Skip cross-campaign pairs. A UnifiedVideo only ever holds posts
      // from the SAME campaign — posts from different campaigns (or with
      // a null campaignId on either side) must never group, even if their
      // thumbnail hashes happen to collide.
      const campA = a.platformPost.connectedAccount.campaignId;
      const campB = b.platformPost.connectedAccount.campaignId;
      if (campA === null || campA !== campB) {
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

      // Both in different groups → skip (merging would create 3+ links)
      if (linkA && linkB) {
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
          b.platformPost.connectedAccount.platform,
        );
        if (!canAdd) continue;
        const blocked = await groupHasExclusion(
          linkA.unifiedVideoId,
          b.platformPostId,
          excludedPairs,
        );
        if (blocked) continue;
        await addToGroup(linkA.unifiedVideoId, b.platformPostId);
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
          a.platformPost.connectedAccount.platform,
        );
        if (!canAdd) continue;
        const blocked = await groupHasExclusion(
          linkB.unifiedVideoId,
          a.platformPostId,
          excludedPairs,
        );
        if (blocked) continue;
        await addToGroup(linkB.unifiedVideoId, a.platformPostId);
        a.platformPost.unifiedVideoLink = {
          id: "",
          unifiedVideoId: linkB.unifiedVideoId,
          manualOverride: false,
        };
        linksCreated++;
        continue;
      }

      // Neither in a group → create new UnifiedVideo
      const group = await prisma.unifiedVideo.create({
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

/** Move all links from groupB into groupA and delete groupB. */
async function mergeGroups(
  keepGroupId: string,
  mergeGroupId: string
): Promise<void> {
  await prisma.$transaction([
    prisma.unifiedVideoLink.updateMany({
      where: { unifiedVideoId: mergeGroupId },
      data: { unifiedVideoId: keepGroupId },
    }),
    prisma.unifiedVideo.delete({ where: { id: mergeGroupId } }),
  ]);
}

/**
 * Whether a UnifiedVideo group can accept a new post of `platform`.
 *
 * A group holds at most 4 posts — one Instagram + one TikTok + one
 * YouTube + one Facebook. The group is full at 4 links, and a platform
 * that is already represented can never take a second post.
 */
async function groupAcceptsPlatform(
  groupId: string,
  platform: string
): Promise<boolean> {
  const links = await prisma.unifiedVideoLink.findMany({
    where: { unifiedVideoId: groupId },
    select: { platformPost: { select: { platform: true } } },
  });
  if (links.length >= 4) return false;
  return !links.some((l) => l.platformPost.platform === platform);
}

/** Add a PlatformPost to an existing UnifiedVideo group. */
async function addToGroup(
  groupId: string,
  platformPostId: string
): Promise<void> {
  await prisma.unifiedVideoLink.create({
    data: {
      unifiedVideoId: groupId,
      platformPostId,
    },
  });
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
