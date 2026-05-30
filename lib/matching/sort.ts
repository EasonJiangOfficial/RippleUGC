/**
 * Sort comparator for matched/synced video cards on the campaign page.
 *
 * Background — each card on the "Posted Videos" section is either:
 *   - a UnifiedVideo group with N PlatformPost members (cross-platform match,
 *     e.g. the same video on TikTok + Instagram + YouTube), or
 *   - a standalone PlatformPost.
 *
 * Each PlatformPost has its own `postedAt` (the timestamp it went live on
 * THAT platform). For a matched group, those timestamps can differ — the
 * creator may have posted to TikTok Monday and to Instagram Wednesday.
 *
 * Sort key per group: `MAX(post.postedAt)` across all members.
 *
 * Rationale:
 *   - "Most recent" intuitively means "this content is the freshest thing
 *     on a platform right now". MAX captures the latest platform appearance.
 *   - If one platform posted and another hasn't yet, MAX surfaces the
 *     platform that DID post (newer wins over null).
 *   - Stable secondary sort by id so two posts with identical MAX timestamps
 *     return deterministic order across re-renders / pagination.
 *
 * Fallback chain for sort score:
 *   1. MAX(posts[].postedAt)           — primary
 *   2. group.postedAt (if provided)    — for non-matched standalone cards
 *      that already expose their own postedAt
 *   3. epoch 0                         — defensive; in practice PlatformPost
 *      .postedAt is non-null in the DB, so this only fires for truly empty
 *      groups, which shouldn't happen but we don't want a NaN sort.
 *
 * Pure helper — no I/O, no Date.now() — so it's safe to test in isolation
 * and trivially memoizable. The API route calls it after the Prisma fetch.
 *
 * Perf tradeoff (option B in the planning doc):
 *   We sort in-memory after the Prisma fetch rather than computing the
 *   sort key in SQL. This is fine because the campaign page paginates
 *   client-side at 5 per page and the typical campaign has < ~50 videos.
 *   If that ever grows (>500 per campaign), the cleaner path is to add a
 *   denormalized `lastPostedAt` column to UnifiedVideo and have the worker
 *   update it whenever a PlatformPost is added or its postedAt changes,
 *   then sort in SQL.
 */

interface SortablePost {
  postedAt: Date | string | null;
}

interface SortableVideoCard {
  id: string;
  postedAt?: Date | string | null;
  posts: readonly SortablePost[];
}

/** Coerce a Date|string|null to a millisecond timestamp, or 0 if absent. */
function toMs(value: Date | string | null | undefined): number {
  if (value == null) return 0;
  if (value instanceof Date) return value.getTime();
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** Sort key for one card: MAX(posts[].postedAt) ▸ card.postedAt ▸ 0. */
export function videoSortScore(card: SortableVideoCard): number {
  let max = 0;
  for (const post of card.posts) {
    const ms = toMs(post.postedAt);
    if (ms > max) max = ms;
  }
  if (max > 0) return max;
  return toMs(card.postedAt);
}

/**
 * Sort matched video cards newest-first by MAX-of-member-postedAt with a
 * deterministic id-based tiebreaker (descending). Pure: returns a new array.
 */
export function sortVideosByMostRecentMatch<T extends SortableVideoCard>(
  cards: readonly T[],
): T[] {
  return [...cards].sort((a, b) => {
    const diff = videoSortScore(b) - videoSortScore(a);
    if (diff !== 0) return diff;
    // Stable secondary sort — newest id wins (cuid is roughly time-sortable
    // but we only rely on it for *determinism*, not chronology).
    return b.id.localeCompare(a.id);
  });
}

/**
 * Sort matched video cards oldest-first. Each card's sort key stays
 * MAX-of-member-postedAt (same definition as `sortVideosByMostRecentMatch`)
 * — we order ascending by that score, with an ascending id tiebreaker.
 *
 * Why not just `sortVideosByMostRecentMatch(...).reverse()`? Reversing
 * silently flips the id tiebreaker direction — which means two cards with
 * identical sort scores swap places when toggling Newest ↔ Oldest, which
 * looks like a UI bug to anyone watching closely. Explicit ascending sort
 * keeps both directions deterministic AND consistent in their tie order.
 */
export function sortVideosByOldestMatch<T extends SortableVideoCard>(
  cards: readonly T[],
): T[] {
  return [...cards].sort((a, b) => {
    const diff = videoSortScore(a) - videoSortScore(b);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}

// ─── Match-panel sort helpers ────────────────────────────────────────────────
//
// These functions sort the list of matched groups inside the ManualMatchPanel
// ("Matched" tab).  The semantics intentionally differ from the campaign-page
// video sort above:
//
//   Views (most/least):
//     Sort key = MAX(platformPost.viewCount) across ALL posts in the group.
//     A video that performed well on even one platform floats to the top of
//     "Most views".  A group with no view data (all zeros) sorts to the
//     bottom of "Most views" (0 is a valid lower bound, not a sentinel for
//     missing data).
//
//   Recency (most recent / oldest):
//     Sort key = MIN(platformPost.postedAt) across ALL posts in the group.
//     This is the date the EARLIEST platform went live — i.e. the video's
//     true "first posted" date.  Choosing MIN (not MAX) reflects the intent:
//     when did this piece of content first appear anywhere? The most-recent
//     option shows groups whose content is newest; oldest surfaces the
//     earliest-published content.
//     Groups with no postedAt data sort to the END of "most recent" (MIN=∞
//     sentinel) and to the FRONT of "oldest" (MIN=0 sentinel) — but in
//     practice every PlatformPost has a non-null postedAt from the DB.

interface SortableMatchedPost {
  viewCount: number;
  postedAt: Date | string | null;
}

interface SortableMatchedGroup {
  id: string;
  platformPosts: readonly SortableMatchedPost[];
}

/**
 * MAX viewCount across all platform posts in a matched group.
 * Returns 0 when the group has no posts (defensive).
 */
export function matchGroupMaxViews(group: SortableMatchedGroup): number {
  let max = 0;
  for (const post of group.platformPosts) {
    if (post.viewCount > max) max = post.viewCount;
  }
  return max;
}

/**
 * MIN(postedAt) across all platform posts in a matched group — i.e. the
 * earliest date this content was published on any platform.
 *
 * Returns Infinity when all postedAt values are null/invalid so that
 * missing-date groups sort to the END of "most recent" (newest first) and
 * to the FRONT of "oldest" orderings, making them the least intrusive.
 */
export function matchGroupOldestPostedAt(group: SortableMatchedGroup): number {
  let min = Infinity;
  for (const post of group.platformPosts) {
    const ms = toMs(post.postedAt);
    if (ms > 0 && ms < min) min = ms;
  }
  return min;
}

/** Sort matched groups most-views first; ties broken deterministically by id. */
export function sortMatchGroupsByMostViews<T extends SortableMatchedGroup>(
  groups: readonly T[],
): T[] {
  return [...groups].sort((a, b) => {
    const diff = matchGroupMaxViews(b) - matchGroupMaxViews(a);
    if (diff !== 0) return diff;
    return b.id.localeCompare(a.id);
  });
}

/** Sort matched groups least-views first; ties broken deterministically by id. */
export function sortMatchGroupsByLeastViews<T extends SortableMatchedGroup>(
  groups: readonly T[],
): T[] {
  return [...groups].sort((a, b) => {
    const diff = matchGroupMaxViews(a) - matchGroupMaxViews(b);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Sort matched groups most-recent first (largest MIN-postedAt first).
 * Groups with no date information sort last.
 */
export function sortMatchGroupsByMostRecent<T extends SortableMatchedGroup>(
  groups: readonly T[],
): T[] {
  return [...groups].sort((a, b) => {
    const aMs = matchGroupOldestPostedAt(a);
    const bMs = matchGroupOldestPostedAt(b);
    // Infinity (no date) sorts last — treat it as 0 for comparison purposes
    // so that dated groups always beat undated ones.
    const aScore = isFinite(aMs) ? aMs : 0;
    const bScore = isFinite(bMs) ? bMs : 0;
    const diff = bScore - aScore;
    if (diff !== 0) return diff;
    return b.id.localeCompare(a.id);
  });
}

/**
 * Sort matched groups oldest first (smallest MIN-postedAt first).
 * Groups with no date information sort last.
 */
export function sortMatchGroupsByOldest<T extends SortableMatchedGroup>(
  groups: readonly T[],
): T[] {
  return [...groups].sort((a, b) => {
    const aMs = matchGroupOldestPostedAt(a);
    const bMs = matchGroupOldestPostedAt(b);
    // Infinity (no date) sorts last — undated groups come after all dated ones.
    if (!isFinite(aMs) && !isFinite(bMs)) return a.id.localeCompare(b.id);
    if (!isFinite(aMs)) return 1;
    if (!isFinite(bMs)) return -1;
    const diff = aMs - bMs;
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}
