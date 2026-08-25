/**
 * UGC Deal detail "older videos / lifetime views" banner.
 *
 * Official Meta and TikTok APIs only return current lifetime view totals
 * on sync/refresh. They do not return "views as of payout day". A deal
 * created after videos already existed, or a post that has left the
 * view-freeze window, can therefore show earnings that no longer match
 * what was paid.
 *
 * Freeze comparison is the LIVE rule from the sync paths
 * (lib/sync/instagram-sync.ts, tiktok-sync.ts, youtube-sync.ts,
 * lib/providers/post-for-me.ts):
 *
 *   differenceInDays(now, postedAt) > resolveViewFreezeDays(...)
 *
 * This module does not invent a window. Callers pass the already-resolved
 * freeze days from resolveViewFreezeDays (lib/view-freeze.ts).
 */
import { differenceInDays } from "date-fns";

export type DealViewWindowPost = {
  postedAt: Date | string | null;
  platform?: string;
};

function asDate(value: Date | string): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Same predicate the sync paths use to stamp `viewsFrozen`.
 */
export function isPostViewsFrozen(
  postedAt: Date,
  freezeDays: number,
  now: Date = new Date(),
): boolean {
  return differenceInDays(now, postedAt) > freezeDays;
}

/**
 * Show the deal-page banner when ANY connected post is older than the
 * deal itself, or has left the resolved view-freeze / payout window.
 *
 * Hide when there are no dated posts, or every dated post was made on or
 * after the deal was created AND is still inside the trackable window.
 */
export function shouldShowDealViewWindowBanner({
  posts,
  dealCreatedAt,
  freezeDays,
  now = new Date(),
}: {
  posts: ReadonlyArray<DealViewWindowPost>;
  dealCreatedAt: Date | string;
  freezeDays: number;
  now?: Date;
}): boolean {
  const dealAt = asDate(dealCreatedAt);
  if (!dealAt) return false;

  return posts.some((post) => {
    if (post.postedAt == null) return false;
    const postedAt = asDate(post.postedAt);
    if (!postedAt) return false;
    return (
      postedAt.getTime() < dealAt.getTime() ||
      isPostViewsFrozen(postedAt, freezeDays, now)
    );
  });
}
