/**
 * Auto-link PlatformPosts that originated from the same ScheduledPost.
 *
 * When a user publishes a video to both Instagram and TikTok via the
 * platform, we know they are the same video. This links them into a
 * UnifiedVideo without needing hash matching.
 */
import { prisma } from "@/lib/prisma";
import { findBrandLockGroupConflict } from "@/lib/override-source";
import { oneBucket, type Bucket } from "./deal-rule";

interface LinkResult {
  groupsCreated: number;
  linksCreated: number;
}

/**
 * Pay-relevant flags the matcher must read to enforce the brand-lock rule
 * (money-safety F3): never auto-group a brand-locked video with a dirty
 * (irrelevant / excluded / self-overridden) sibling — group pay is `.some()`.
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
 * Canonical pair key for MatchExclusion lookup — the two ids sorted, so
 * (A,B) and (B,A) collapse to one key. Matches lib/matching/match.ts.
 */
function pairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}:${idB}` : `${idB}:${idA}`;
}

/** True if no pair within `posts` carries a manual-unmatch exclusion. */
function subsetIsExclusionFree<T extends { id: string }>(
  posts: readonly T[],
  excludedPairs: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < posts.length; i++) {
    for (let j = i + 1; j < posts.length; j++) {
      if (excludedPairs.has(pairKey(posts[i].id, posts[j].id))) return false;
    }
  }
  return true;
}

/**
 * The largest subset of `posts` with no manually-unmatched pair inside it.
 *
 * A UnifiedVideo holds at most 4 posts, so `posts` is tiny (2–4). We
 * enumerate every subset and return the biggest exclusion-free one — this
 * is optimal, unlike a greedy pass which could drop a valid {A,C} given
 * exclusions {A,B},{B,C}.
 *
 * Determinism: `posts` arrives in DB row order, which is not stable across
 * queries. We FIRST sort by post id, then enumerate subsets by ascending
 * bitmask — so when two equally-large exclusion-free subsets tie (e.g. {A,B}
 * vs {A,C} when only {B,C} is excluded), the same one is always chosen
 * regardless of the order the rows came back from Postgres.
 */
function largestExclusionFreeSubset<T extends { id: string }>(
  posts: readonly T[],
  excludedPairs: ReadonlySet<string>,
): T[] {
  // Sort by id so the bitmask tie-break is independent of DB row order.
  const sorted = [...posts].sort((a, b) => (a.id < b.id ? -1 : 1));
  let best: T[] = [];
  for (let mask = 1; mask < 1 << sorted.length; mask++) {
    const subset: T[] = [];
    for (let i = 0; i < sorted.length; i++) {
      if (mask & (1 << i)) subset.push(sorted[i]);
    }
    if (
      subset.length > best.length &&
      subsetIsExclusionFree(subset, excludedPairs)
    ) {
      best = subset;
    }
  }
  return best;
}

/**
 * Group cross-platform PlatformPosts that originated from the same
 * ScheduledPost into a UnifiedVideo.
 *
 * Pass `scheduledPostId` to process just one post — the worker does this
 * after a publish so it doesn't re-scan the user's entire history on every
 * publish (scenarios P1-10, an N+1 over all published posts). Omit it to
 * process every published post for the user (used by the daily cron).
 */
export async function linkFromScheduledPosts(
  userId: string,
  scheduledPostId?: string,
): Promise<LinkResult> {
  // Find published scheduled posts with targets that have platformPostIds.
  // Scoped to one post when `scheduledPostId` is given.
  const scheduledPosts = await prisma.scheduledPost.findMany({
    where: {
      userId,
      ...(scheduledPostId ? { id: scheduledPostId } : {}),
      status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] },
      targets: {
        some: {
          platformPostId: { not: null },
        },
      },
    },
    select: {
      id: true,
      videoId: true,
      targets: {
        // Only targets that actually published (have a platform post id). We
        // resolve their PlatformPosts via PlatformPost.scheduledPostTargetId
        // (the authoritative FK) — NOT the platformPostId string. The PFM
        // phantom-promotion rewrites a row's platformPostId from the v_pub_url
        // ref to the native id, so matching on the string would miss the
        // promoted row and orphan it (the fuzzy matchers skip Ripple posts).
        where: { platformPostId: { not: null } },
        select: { id: true },
      },
    },
  });

  // Load this user's manual-unmatch exclusions. Even though two posts came
  // from the SAME ScheduledPost (a strong same-video signal), a user who
  // manually unmatched them has made an explicit decision that must stick —
  // otherwise the next dashboard/refresh-driven scheduled-link pass would
  // silently re-merge the pair. Mirrors caption-match.ts / match.ts.
  const exclusions = await prisma.matchExclusion.findMany({
    where: { userId },
    select: { platformPostIdA: true, platformPostIdB: true },
  });
  const excludedPairs = new Set(
    exclusions.map((e) => pairKey(e.platformPostIdA, e.platformPostIdB)),
  );

  let groupsCreated = 0;
  let linksCreated = 0;

  for (const post of scheduledPosts) {
    if (post.targets.length < 1) continue;

    // Find the PlatformPost records for each target
    const allPlatformPosts = await prisma.platformPost.findMany({
      where: { OR: [
        { scheduledPostTargetId: { in: post.targets.map((t) => t.id) } },
        { facebookCrosspostTargetId: { in: post.targets.map((t) => t.id) } },
      ] },
      select: {
        id: true,
        platform: true,
        connectedAccount: { select: { platform: true, campaignId: true } },
        unifiedVideoLink: { select: { unifiedVideoId: true } },
        // Money-safety (F3): carry brand-lock flags for the group guards below.
        ...BRAND_LOCK_FLAG_SELECT,
      },
    });

    // Exact buckets (deal-rule.ts): a UnifiedVideo holds ONE bucket — one
    // deal, or all no deal. Split the legs by bucket and group EACH bucket's
    // legs as its own video (when it has 2+ legs on distinct platforms). The
    // fuzzy matchers skip Ripple-published posts, so this is the only path
    // that can ever regroup them: keeping just one bucket left the others
    // (e.g. the legs the multi-deal repair split off) ungrouped forever.
    // Fixed order (deals by id, then no deal) so a pass is deterministic.
    const byBucket = new Map<Bucket, (typeof allPlatformPosts)[number][]>();
    for (const p of allPlatformPosts) {
      const key = p.connectedAccount.campaignId;
      const list = byBucket.get(key);
      if (list) list.push(p);
      else byBucket.set(key, [p]);
    }
    const cohorts = [...byBucket.entries()]
      .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : 1))
      .map(([, legs]) => legs);

    for (const oneBucketPosts of cohorts) {
      // Take at most one post per platform — a UnifiedVideo holds one
      // Instagram + one TikTok + one YouTube + one Facebook post (max 4).
      // A video the user published to ANY 2+ platforms (IG+TikTok, IG+FB,
      // TikTok+YouTube, … or all four) should be grouped.
      const byPlatform = new Map<string, (typeof allPlatformPosts)[number]>();
      for (const p of oneBucketPosts) {
        const platform = p.platform ?? p.connectedAccount.platform;
        if (!byPlatform.has(platform)) byPlatform.set(platform, p);
      }
      const platformPosts = Array.from(byPlatform.values());
      if (platformPosts.length < 2) continue; // need 2+ distinct platforms

      // Check if any are already in a group
      const existingGroupId = platformPosts.find(
        (p) => p.unifiedVideoLink
      )?.unifiedVideoLink?.unifiedVideoId;

      // Filter to only un-linked posts
      const unlinked = platformPosts.filter((p) => !p.unifiedVideoLink);
      if (unlinked.length === 0) continue;

      if (existingGroupId) {
        // Add unlinked posts to the existing group — but skip any post the
        // user manually unmatched from a current member of that group, OR
        // from another post being added in this same pass. Without this, an
        // unmatched scheduled-post pair would re-link on the next
        // dashboard/refresh-driven pass.
        let candidates = unlinked;
        if (excludedPairs.size > 0) {
          const memberIds = (
            await prisma.unifiedVideoLink.findMany({
              where: { unifiedVideoId: existingGroupId },
              select: { platformPostId: true },
            })
          ).map((l) => l.platformPostId);
          const accepted: typeof unlinked = [];
          for (const p of unlinked) {
            // Reject if excluded against an existing member …
            if (memberIds.some((m) => excludedPairs.has(pairKey(p.id, m)))) {
              continue;
            }
            // … or against a post already accepted into this same batch.
            if (accepted.some((q) => excludedPairs.has(pairKey(p.id, q.id)))) {
              continue;
            }
            accepted.push(p);
          }
          candidates = accepted;
        }
        if (candidates.length === 0) continue;
        // Money-safety (F3): never add a candidate whose inclusion would pair a
        // brand-locked member with a dirty one. Check each against the existing
        // members PLUS the candidates already accepted this pass (so two
        // conflicting newcomers can't slip in together). Fail closed — the video
        // stays where it is.
        const existingMemberFlags = await prisma.platformPost.findMany({
          where: { unifiedVideoLink: { unifiedVideoId: existingGroupId } },
          select: {
            ...BRAND_LOCK_FLAG_SELECT,
            // deal-rule.ts: the group may hold a post from another bucket (a
            // deal rebind after grouping).
            connectedAccount: { select: { campaignId: true } },
          },
        });
        const memberBuckets = existingMemberFlags.map(
          (m) => m.connectedAccount.campaignId,
        );
        const acceptedFlags: {
          manualEarningsOverride: unknown;
          overrideSource: string | null;
          overrideReason?: string | null;
          markedIrrelevantAt: Date | null;
          excludeFromEarnings: boolean;
        }[] = [...existingMemberFlags];
        const safeCandidates: typeof candidates = [];
        for (const p of candidates) {
          // The leg and EVERY member must share one bucket (deal-rule.ts).
          if (!oneBucket([...memberBuckets, p.connectedAccount.campaignId])) {
            console.log(
              `[Matching] Skipped scheduled add of ${p.id} into group ` +
                `${existingGroupId}: the group holds another bucket`,
            );
            continue;
          }
          if (findBrandLockGroupConflict([...acceptedFlags, p])) {
            console.log(
              `[Matching] Skipped brand-lock-unsafe scheduled add of ${p.id} ` +
                `into group ${existingGroupId}`,
            );
            continue;
          }
          acceptedFlags.push(p);
          safeCandidates.push(p);
        }
        if (safeCandidates.length === 0) continue;
        await prisma.unifiedVideoLink.createMany({
          data: safeCandidates.map((p) => ({
            unifiedVideoId: existingGroupId,
            platformPostId: p.id,
          })),
          skipDuplicates: true,
        });
        linksCreated += safeCandidates.length;
      } else {
        // Create a new group — but never co-group a pair the user manually
        // unmatched, even when both posts came from the same ScheduledPost.
        //
        // A group holds at most 4 posts (one IG + one TikTok + one YouTube +
        // one Facebook), so `platformPosts` has 2-4 entries. Pick the LARGEST
        // subset with no excluded pair — exhaustively, so the result is deterministic and
        // doesn't depend on DB row order (a plain greedy pass could discard a
        // valid {A,C} when exclusions are {A,B} and {B,C}).
        const groupPosts =
          excludedPairs.size > 0
            ? largestExclusionFreeSubset(platformPosts, excludedPairs)
            : platformPosts;
        if (groupPosts.length < 2) continue; // need 2+ after exclusions
        // Money-safety (F3): never create a group pairing a brand-locked post
        // with a dirty one — the group's `.some()` pay would erase the brand's
        // amount. Even posts from the SAME ScheduledPost must not launder a
        // creator-set irrelevant/exclude flag onto a brand-locked leg.
        if (findBrandLockGroupConflict(groupPosts)) {
          console.log(
            `[Matching] Skipped brand-lock-unsafe scheduled group: ` +
              groupPosts.map((p) => p.id).join(", "),
          );
          continue;
        }
        await prisma.unifiedVideo.create({
          data: {
            userId,
            videoId: post.videoId,
            links: {
              create: groupPosts.map((p) => ({
                platformPostId: p.id,
              })),
            },
          },
        });
        groupsCreated++;
        linksCreated += groupPosts.length;
      }
    }
  }

  console.log(
    `[Matching] Scheduled post linking: ${groupsCreated} groups, ${linksCreated} links`
  );
  return { groupsCreated, linksCreated };
}
