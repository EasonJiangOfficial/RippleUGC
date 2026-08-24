/**
 * Wire shape for the EDITORIAL candidate of the public review page.
 *
 * A superset of `PublicReviewView` (lib/review-link/types.ts). Every added
 * field is listed here with the reason it is safe on an anonymous,
 * token-addressed surface, because that page's whole security story is an
 * ALLOWLIST: nothing reaches the browser unless it is named in a literal.
 *
 * ADDED, and why each is allowed:
 *  - `hashtags`      What actually publishes is `description + "\n\n" + tags`
 *                    (lib/posts/final-caption.ts). 79% of reviewable posts
 *                    carry tags, several of them PAID-PARTNERSHIP DISCLOSURE
 *                    tags. A reviewer signing off on the caption while the
 *                    disclosure is hidden is signing off blind on the one
 *                    thing they carry legal exposure for. Brand-authored text
 *                    shown back to the brand.
 *  - `platforms`     Platform ENUM values only, from ConnectedAccount.platform
 *                    via `approvalPlatforms()`. NEVER the account handle,
 *                    NEVER followers, NEVER any OAuth material.
 *  - `scheduledAt`   Already loaded by PUBLIC_REVIEW_SELECT and withheld. Tells
 *                    the reviewer whether their decision is urgent.
 *  - `campaignLogoUrl` The brand's own logo, already shown to anyone it shares
 *                    a brief with. The strongest identity signal available.
 *  - `reference`     A third-party PUBLIC video the creator worked from. Its
 *                    permalink and handle are already public on Instagram or
 *                    TikTok. Labelled "reference" so nobody reads it as the
 *                    submitting creator's own work.
 *
 * STILL FORBIDDEN, and not negotiable: pay of any kind, creator email or id,
 * every ConnectedAccount column including `username`, PlatformPost metrics,
 * campaign notes, the raw PostStatus enum, and every internal id.
 */

/** Platform enum values only. Never a handle. */
export type ReviewPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

/**
 * The reference video, snapshot-first with a live-stats overlay.
 *
 * Split deliberately: `title` / `thumbnailUrl` / `postUrl` / `platform` come
 * from `ScheduledPost.referenceVideoSnapshot`, which is captured at link time
 * and is ALWAYS present when a reference is attached. The metrics come from a
 * live lookup into TrendVideo or PublicCreatorVideo, which may miss: those
 * tables churn, and 23% of PUBLIC_CREATOR_VIDEO references no longer have a
 * surviving source row. So every metric is independently nullable and the
 * layout must not collapse when they are all absent.
 */
export interface EditorialReference {
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly postUrl: string | null;
  readonly platform: string | null;
  /** Handle of the THIRD-PARTY public creator, not the submitting creator. */
  readonly creatorHandle: string | null;
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
}

export interface EditorialReviewData {
  readonly status: string;
  readonly availableActions: readonly string[];
  readonly campaignName: string | null;
  readonly campaignLogoUrl: string | null;
  readonly caption: string;
  /** Already split on whitespace. Empty array means "no tags", not "unknown". */
  readonly hashtags: readonly string[];
  readonly creatorName: string | null;
  readonly videoUrl: string | null;
  readonly thumbnailUrl: string | null;
  readonly platforms: readonly string[];
  readonly scheduledAt: string | null;
  readonly submittedFeedback: string | null;
  readonly expiresAt: string;
  readonly reference: EditorialReference | null;
}
