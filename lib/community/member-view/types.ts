/**
 * Types for the CREATOR-FACING community member view (the leaderboard a creator
 * sees of their PEERS in a community). NO money anywhere — these shapes carry no
 * earnings/pay/payout field BY DESIGN, and the aggregation that fills them never
 * reads a money column. This is the hard privacy boundary that separates what a
 * peer creator may see from the leader dashboard (which DOES surface read-only
 * earnings METRICS — see app/api/community/dashboard).
 *
 * Distinct from `lib/community/types.ts` (`CommunityMemberRow`) and the existing
 * `app/api/communities/*` member-facing path: this view adds the richer
 * per-member metrics the spec calls for (avg views, cadence, engagement rate,
 * followers) PLUS a per-member video drill-down, and ranks members in a single
 * leaderboard with the viewer's own row flagged.
 *
 * See docs/plans/community-feature.md.
 */
import type { MemberDashboardData } from "@/lib/community/member-view/dashboard-types";
import type { BrandThemeColors } from "@/lib/brand-theme";

/** A single video in a member's drill-down. Money-free. */
export interface MemberVideo {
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
 * One member's ranked row in the community leaderboard, with the full set of
 * VISIBLE metrics every member may see about every other member. NO money.
 */
export interface MemberLeaderboardRow {
  /** 1-based rank by total views (desc). */
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  /** Distinct platforms the member has posted to (e.g. ["INSTAGRAM","TIKTOK"]). */
  platforms: string[];
  /** Total cross-platform reach (sum of PlatformPost.viewCount). */
  totalViews: number;
  /** De-duped video count (cross-posted videos count once via UnifiedVideo). */
  videoCount: number;
  /** totalViews / videoCount; 0 when the member has no videos. */
  avgViews: number;
  /** Posting cadence — videos per week over the member's active span; 0 when <2 posts. */
  postsPerWeek: number;
  /** (likes + comments) / views across all the member's content; 0 when no views. */
  engagementRate: number;
  /** Total follower count summed across the member's connected accounts. */
  followers: number;
  /** True for exactly one row: the creator viewing the leaderboard ("you"). */
  isViewer: boolean;
  /** This member's videos for the drill-down (thumbnails + per-video metrics). */
  videos: MemberVideo[];
}

/** Full creator-facing community response. NO money anywhere. */
export interface MemberViewResponse {
  communityName: string;
  /**
   * The community leader's uploaded logo, resolved to a browser-renderable URL
   * (signed storage URL or passthrough https). Shown beside the community name
   * in the creator-facing header. Null when the leader set no logo (or the
   * value failed to resolve) → the header falls back to name-only.
   */
  communityLogo: string | null;
  /**
   * The community's brand theme (validated colors only — NO logo): the member
   * view re-skins itself with these for the duration of the page while the
   * sidebar keeps the RIPPLE logo, unlike the community-leader login
   * experience. Null when the community has no usable theme → members see the
   * default app styling.
   */
  theme: BrandThemeColors | null;
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
  /** The viewer's own rank (1-based), or null if they have no row. */
  viewerRank: number | null;
  /** All members ranked by total views (desc), viewer's row flagged. */
  leaderboard: MemberLeaderboardRow[];
  /**
   * The MONEY-FREE community dashboard bundle (hero KPIs · trends · roster
   * health · top content) scoped to this community's members. Mirrors the rich
   * leader-dashboard visuals MINUS every earnings/spend lane (no Earnings KPI,
   * no earnings trend band, no Campaigns band) — see
   * `lib/community/member-view/dashboard-types.ts`. Null on the defensive
   * empty-community path (caller is a member, so normally always present) AND
   * when the org owner has hidden community-wide analytics (see
   * `communityAnalyticsHidden`).
   */
  dashboard: MemberDashboardData | null;
  /**
   * True when the org owner set `showMemberCommunityAnalytics=false`: the
   * community-WIDE analytics (hero totals, dashboard bands, peer leaderboard)
   * are withheld server-side (`dashboard:null`, `leaderboard:[]`, zeroed
   * totals) — the client hides those surfaces but keeps the member's OWN rank
   * ("You're #N of M"). Absent/false → analytics shown (default). Optional so
   * cached/older payloads (which never carried it) read as "not hidden".
   */
  communityAnalyticsHidden?: boolean;
}
