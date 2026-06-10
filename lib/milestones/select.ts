/**
 * Post view-milestone selection — PURE helpers consumed by the 06:45 UTC
 * `worker/post-milestone-emails.ts` cron and unit tests. No database access.
 *
 * Semantics:
 *  - `PlatformPost.milestoneEmailedViews` stores the highest tier VALUE
 *    already emailed for the post (e.g. 50000), null = never emailed.
 *  - Each run sends ONLY the highest newly-crossed tier per post: a post
 *    jumping 3k to 60k gets one 50k email, never three.
 *  - A defensive per-run cap keeps a backfilled view-sync from blasting
 *    thousands of emails at once; when over the cap, the HIGHEST tiers win
 *    (a 1M congrats is never dropped in favor of a 5k one) and the overflow
 *    is reported so the cron can log it. Uncapped posts are picked up on the
 *    next run because the column only advances after a successful enqueue.
 */

/** Milestone tiers, ascending. */
export const MILESTONE_TIERS = [
  5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000,
] as const;

export type MilestoneTier = (typeof MILESTONE_TIERS)[number];

/** Highest tier at/below `viewCount`, or null below the first tier. */
export function highestTierReached(viewCount: number): MilestoneTier | null {
  let reached: MilestoneTier | null = null;
  for (const tier of MILESTONE_TIERS) {
    if (viewCount >= tier) reached = tier;
    else break;
  }
  return reached;
}

/**
 * The single tier to email for a post this run: the highest tier reached,
 * but only when it is ABOVE the highest tier already emailed. Exact
 * boundaries count (viewCount === 5000 crosses the 5000 tier).
 */
export function newlyCrossedTier(
  viewCount: number,
  milestoneEmailedViews: number | null,
): MilestoneTier | null {
  const reached = highestTierReached(viewCount);
  if (reached === null) return null;
  if (milestoneEmailedViews !== null && reached <= milestoneEmailedViews) {
    return null;
  }
  return reached;
}

/** Lean post projection the selector consumes. */
export interface MilestonePostRow {
  id: string;
  viewCount: number;
  milestoneEmailedViews: number | null;
}

export interface MilestoneSend {
  id: string;
  tier: MilestoneTier;
}

export interface MilestoneSelection {
  /** Posts to email this run, highest tiers first, capped. */
  selected: MilestoneSend[];
  /** Qualifying sends dropped by the cap (picked up by later runs). */
  overflow: number;
}

/**
 * Pick the capped set of milestone emails for one run. Deterministic:
 * qualifying posts sort by tier descending, then by input order.
 */
export function selectMilestoneSends(
  posts: readonly MilestonePostRow[],
  cap: number,
): MilestoneSelection {
  const qualifying: MilestoneSend[] = [];
  for (const post of posts) {
    const tier = newlyCrossedTier(post.viewCount, post.milestoneEmailedViews);
    if (tier !== null) qualifying.push({ id: post.id, tier });
  }
  // Stable sort: bigger milestones first; ties keep scan order.
  const ordered = [...qualifying].sort((a, b) => b.tier - a.tier);
  const selected = ordered.slice(0, Math.max(0, cap));
  return { selected, overflow: ordered.length - selected.length };
}
