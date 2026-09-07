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
  /** Lifetime views as last synced. Absent or invalid counts as 0. */
  viewCount?: number | null;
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
export function shouldShowDealViewWindowBanner(args: {
  posts: ReadonlyArray<DealViewWindowPost>;
  dealCreatedAt: Date | string;
  freezeDays: number;
  now?: Date;
}): boolean {
  return dealViewWindowRisk(args).atRiskPosts > 0;
}

/**
 * The SUBSTANCE behind the banner: how many connected posts are at risk of
 * earnings drift, and how many views those posts carry.
 *
 * `atRiskViews` is the drift EXPOSURE — the view total whose earnings the
 * page can no longer reconcile against payout-time numbers. It is what the
 * dismissal baselines against (lib/campaigns/deal-view-window-dismiss.ts):
 * dismiss is permanent until this figure grows materially, i.e. until posts
 * carrying real views newly entered the at-risk set. A frozen post's
 * viewCount stops moving (the sync paths honour `viewsFrozen`), so this
 * number only climbs when there is genuinely new drift to warn about.
 */
export function dealViewWindowRisk({
  posts,
  dealCreatedAt,
  freezeDays,
  now = new Date(),
}: {
  posts: ReadonlyArray<DealViewWindowPost>;
  dealCreatedAt: Date | string;
  freezeDays: number;
  now?: Date;
}): { atRiskPosts: number; atRiskViews: number } {
  const dealAt = asDate(dealCreatedAt);
  if (!dealAt) return { atRiskPosts: 0, atRiskViews: 0 };

  let atRiskPosts = 0;
  let atRiskViews = 0;
  for (const post of posts) {
    if (post.postedAt == null) continue;
    const postedAt = asDate(post.postedAt);
    if (!postedAt) continue;
    if (
      postedAt.getTime() < dealAt.getTime() ||
      isPostViewsFrozen(postedAt, freezeDays, now)
    ) {
      atRiskPosts += 1;
      const views = Number(post.viewCount);
      if (Number.isFinite(views) && views > 0) atRiskViews += views;
    }
  }
  return { atRiskPosts, atRiskViews };
}

/**
 * Row-level version of `isPostViewsFrozen` for UI: tolerant of the shapes a
 * wire payload actually carries (an ISO string, a missing date, a freeze
 * window the host has not resolved yet).
 *
 * Deliberately DERIVED, never read off `PlatformPost.viewsFrozen`: that
 * column is only stamped when a sync path runs, so a post can be past its
 * window and still unstamped, and a row driven by the flag would then claim
 * to be live when it is not. Same predicate, same window, as the banner —
 * which is why the two can never disagree on the same data.
 */
export function isRowViewsFrozen(
  postedAt: Date | string | null | undefined,
  freezeDays: number | null | undefined,
  now: Date = new Date(),
): boolean {
  if (typeof freezeDays !== "number" || !Number.isFinite(freezeDays)) {
    return false;
  }
  if (postedAt == null) return false;
  const posted = asDate(postedAt);
  if (!posted) return false;
  return isPostViewsFrozen(posted, freezeDays, now);
}
