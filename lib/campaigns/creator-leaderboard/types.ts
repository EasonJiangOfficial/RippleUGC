/**
 * Types for the CREATOR-FACING per-campaign leaderboard — the board a creator
 * sees of the OTHER creators in the SAME brand-sponsored campaign, so they can
 * benchmark THEIR performance against their peers on this one campaign.
 *
 * Hard privacy boundary (security-critical): these shapes carry NO money field
 * for ANY creator — not the viewer, not their peers. The aggregation that fills
 * them reads NO money column (no paymentPerVideo*, no manualEarningsOverride, no
 * Payment model) and deliberately does NOT import any earnings aggregator. A
 * creator may still see their OWN earnings ELSEWHERE on the campaign page (the
 * existing CampaignStatsCard / earnings UI), but never another creator's money
 * here. See the per-campaign analog of docs/plans/community-feature.md.
 *
 * Scope: every metric below is THIS campaign's slice only — views/engagement on
 * PlatformPosts whose connected account is currently attached to this campaign.
 * Never another campaign, never the brand's other campaigns.
 */

/** A single video in a creator's per-campaign drill-down. Money-free. */
export interface CampaignCreatorVideo {
  /** PlatformPost id (stable key). */
  id: string;
  platform: string;
  /** Thumbnail / media URL for the video card (may be null). */
  thumbnailUrl: string | null;
  caption: string | null;
  views: number;
  likes: number;
  comments: number;
  /** (likes + comments) / views; 0 when the video has no views. */
  engagementRate: number;
  /** ISO timestamp the video was posted on the platform (may be null). */
  postedAt: string | null;
}

/**
 * One creator's ranked row in the per-campaign leaderboard, with the full set of
 * VISIBLE metrics every participant may see about every other participant. NO
 * money — not for the viewer, not for peers.
 */
export interface CampaignCreatorRow {
  /** 1-based rank by total views (desc) within THIS campaign. */
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  /** Distinct platforms the creator has posted to in this campaign. */
  platforms: string[];
  /** Total cross-platform reach in THIS campaign (sum of PlatformPost.viewCount). */
  totalViews: number;
  /** De-duped video count (cross-posted videos count once via UnifiedVideo). */
  videoCount: number;
  /** totalViews / videoCount; 0 when the creator has no videos here. */
  avgViews: number;
  /** (likes + comments) / views across this campaign's content; 0 when no views. */
  engagementRate: number;
  /** True for exactly one row: the creator viewing the leaderboard ("you"). */
  isViewer: boolean;
  /** This creator's videos in this campaign for the drill-down (money-free). */
  videos: CampaignCreatorVideo[];
}

/**
 * Full creator-facing per-campaign leaderboard response. NO money anywhere.
 *
 * `eligible === false` means there is no leaderboard to show — an own /
 * non-brand-sponsored / community campaign, or a brand-sponsored campaign with
 * fewer than 2 distinct creators (nobody to compare to). In that case
 * `leaderboard` is empty and the UI renders nothing.
 */
export interface CampaignLeaderboardResponse {
  /** True only for a brand-sponsored campaign with ≥2 distinct creators. */
  eligible: boolean;
  /** Distinct creator count on this campaign (0 when not eligible). */
  totalCreators: number;
  /** De-duped video count across all creators in this campaign. */
  totalVideos: number;
  /** Total reach across all creators in this campaign. */
  totalViews: number;
  /** The viewer's own rank (1-based), or null if they have no row. */
  viewerRank: number | null;
  /** All creators ranked by total views (desc), the viewer's row flagged. */
  leaderboard: CampaignCreatorRow[];
}
