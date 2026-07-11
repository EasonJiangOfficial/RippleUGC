/**
 * Client-safe shapes for the campaign-wide brand feedback feed.
 *
 * Mirrors the JSON returned by GET /api/campaigns/[id]/feedback. Pure types —
 * NO server imports — shared by the feed component, the route, and their
 * tests (same pattern as lib/campaigns/creator-leaderboard/types).
 *
 * PRIVACY BY SHAPE: there is no money field, no email field, and no
 * approval-status internals here — only the feedback itself plus the minimal
 * video-card context (caption snippet, platforms, thumbnail) and the
 * creator's display name.
 */

/** One piece of brand rejection feedback, campaign-wide. */
export interface CampaignFeedbackItem {
  readonly postId: string;
  /** Caption snippet of the rejected submission (may be empty). */
  readonly caption: string;
  /** Distinct platforms the post targeted (e.g. ["TIKTOK", "INSTAGRAM"]). */
  readonly platforms: readonly string[];
  /** Public thumbnail URL of the submitted video, when one exists. */
  readonly thumbnailUrl: string | null;
  /** The brand's feedback (always non-empty in this feed). */
  readonly reason: string;
  /** The submitting creator's display name (never their email). */
  readonly creatorName: string | null;
  /** ISO timestamp of when the feedback was given. */
  readonly decidedAt: string;
}

/** GET /api/campaigns/[id]/feedback response. */
export interface CampaignFeedbackResponse {
  readonly items: readonly CampaignFeedbackItem[];
  /**
   * True only for a genuine brand-sponsored campaign (brandId set + non-COMMUNITY
   * brand). Drives the feed heading: "Brand feedback" for a brand-sponsored
   * campaign, "Ripple team feedback" for an Ultra creator's community campaign
   * (the VA/Ripple team reviewed it, not a brand). Optional so an older cached
   * payload still typechecks — the feed defaults to the brand heading when absent.
   */
  readonly isBrandSponsored?: boolean;
}
