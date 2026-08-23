/**
 * Wire shape for the CINEMA candidate of the public review page.
 *
 * Extends `PublicReviewView` with the four things a brand reviewer needs and
 * cannot see today. Every field here is on the SAFE side of the privacy line
 * in `lib/review-link/public-view.ts`:
 *
 *  - `hashtags`      what actually publishes alongside the caption. 81% of
 *                    reviewable posts carry them and the page shows none, so a
 *                    reviewer signs off on a caption that is not the caption.
 *                    Includes the disclosure tags (partner / ad) they are on
 *                    the hook for.
 *  - `platforms`     platform ENUM values only. Never a handle, never a
 *                    ConnectedAccount id, never a follower count.
 *  - `publishesAt`   already selected server-side today and thrown away. Tells
 *                    a reviewer whether their decision is urgent.
 *  - `reference`     the video the creator worked from. Snapshot first (always
 *                    present when a reference exists), live stats layered on
 *                    top and allowed to be absent.
 *
 * Deliberately ABSENT, and it must stay that way: pay, budgets, campaign
 * notes, creator email or id, connected-account handles or tokens, the raw
 * PostStatus enum, publishJobId, live PlatformPost metrics, sibling posts.
 */
import type { PublicReviewView } from "@/lib/review-link/types";

/** The three platform enum values this product publishes to. */
export type ReviewPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

/**
 * A reference video, snapshot-first. `title` / `thumbnailUrl` / `postUrl` /
 * `platform` come off `ScheduledPost.referenceVideoSnapshot`, which is
 * captured at link time and never carries stats. The counts and the handle are
 * a LIVE lookup against TrendVideo / PublicCreatorVideo and are frequently
 * missing: 23% of PUBLIC_CREATOR_VIDEO source rows have already been swept by
 * ingestion churn, and there is no foreign key to stop it. Absent is normal.
 * Render nothing rather than a zero.
 *
 * The handle and permalink belong to a THIRD-PARTY public creator who is not a
 * Ripple user. Both are already public on Instagram / TikTok, but the block
 * must say plainly that this is not the submitting creator's own work.
 */
export interface CinemaReference {
  readonly title: string | null;
  /**
   * Absolute https URL only. A value like `/api/thumbnail?id=...` is REJECTED
   * upstream: that route calls `requireSession`, so on an anonymous page it
   * would 401 into a broken frame and, worse, would be an authenticated
   * internal endpoint quietly linked from a public surface.
   */
  readonly thumbnailUrl: string | null;
  readonly postUrl: string | null;
  readonly platform: string | null;
  readonly creatorHandle: string | null;
  readonly viewCount: number | null;
  readonly likeCount: number | null;
  readonly commentCount: number | null;
}

export interface CinemaReviewData extends PublicReviewView {
  /** Already split on whitespace. Empty array when the post publishes bare. */
  readonly hashtags: readonly string[];
  readonly platforms: readonly ReviewPlatform[];
  /**
   * PRE-FORMATTED on the server (e.g. "Sun, Aug 23 at 2:07 AM"), not an ISO
   * string. Date formatting depends on locale and timezone, so doing it in the
   * client would produce a server/client text mismatch and a hydration warning
   * on a page whose whole job is to look trustworthy to a stranger.
   */
  readonly publishesAt: string | null;
  /** Pre-formatted expiry, same reason. */
  readonly expiresOn: string;
  readonly reference: CinemaReference | null;
}
