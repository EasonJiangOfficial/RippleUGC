/**
 * Types for the CREATOR-FACING community member view. NO money anywhere — these
 * shapes carry no earnings/pay/payout field BY DESIGN, and the aggregation that
 * fills them never reads a money column.
 *
 * PEER-ANALYTICS PRIVACY (owner, 2026-08-08: "on student view … remove them
 * being able to see the other members analytics"): a member is served a
 * names-only ROSTER of their community plus their OWN stats. The rich
 * per-member metrics below (`MemberLeaderboardRow` — views, avg views, cadence,
 * engagement, followers, the video drill-down) are still COMPUTED server-side,
 * because the viewer's own row and their `viewerRank` come from the same ranked
 * pass, but only the VIEWER's row is ever serialized to a member
 * (`MemberViewResponse.viewerStats`). Peers arrive as {@link MemberRosterEntry}
 * — identity only, no metric field exists on the shape to leak. Leaders are
 * unaffected: their own dashboards/leaderboards are separate routes.
 *
 * Distinct from `lib/community/types.ts` (`CommunityMemberRow`) and the existing
 * `app/api/communities/*` member-facing path.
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
 * One member's ranked row as computed SERVER-SIDE (views, cadence, engagement,
 * followers, video drill-down). NO money.
 *
 * NOT a peer-visible shape any more: the ranked pass runs for the whole
 * community (it is what produces `viewerRank` and the community-wide totals),
 * but the ONLY row ever serialized to a member is their OWN
 * (`MemberViewResponse.viewerStats`). Peers reach the browser as
 * {@link MemberRosterEntry}. Adding a metric here therefore does NOT expose it
 * to peers — the roster is built from an explicit identity allowlist in
 * `app/api/community/[communityId]/members-view/route.ts`, and pinned by that
 * route's derived no-peer-metrics test.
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

/**
 * A peer as a member sees them: IDENTITY ONLY. No views, no rank, no cadence,
 * no engagement, no followers, no videos — there is no metric field on this
 * shape to leak, which is the same "the type has nothing to fill" boundary the
 * money rule uses. The roster is name-sorted, NOT views-sorted, so even the
 * ORDER carries no performance signal.
 *
 * Owner request (2026-08-08): "on student view can you remove them being able
 * to see the other members analytics?" — the members list itself was kept (the
 * ask was to remove the analytics, not the roster).
 */
export interface MemberRosterEntry {
  creatorId: string;
  name: string | null;
  image: string | null;
  /** True for exactly one entry: the creator viewing the roster ("you"). */
  isViewer: boolean;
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
  /**
   * The community roster the member may see: IDENTITY ONLY, name-sorted, with
   * their own entry flagged. Replaced the peer LEADERBOARD (which carried every
   * peer's views/avg views/cadence/engagement/followers + their videos) —
   * withheld at the SERVER, so peer metrics never reach the browser at all
   * rather than being hidden with CSS. Empty when the owner has also hidden
   * community-wide analytics (see `communityAnalyticsHidden`).
   */
  roster: MemberRosterEntry[];
  /**
   * The viewer's OWN metrics row (the same rich shape as before) — "other
   * members' analytics" was the ask, so a member keeps their own. Null when the
   * viewer has no row (defensive) or when community-wide analytics are hidden.
   */
  viewerStats: MemberLeaderboardRow | null;
  /**
   * The MONEY-FREE, PEER-FREE community dashboard bundle (hero KPIs · trends ·
   * platform mix) scoped to this community's members. Mirrors the rich
   * leader-dashboard visuals MINUS every earnings/spend lane (no Earnings KPI,
   * no earnings trend band, no Campaigns band) AND MINUS every per-peer band
   * (no creators-health rows, no top-videos grid) — see
   * `lib/community/member-view/dashboard-types.ts`. Null on the defensive
   * empty-community path (caller is a member, so normally always present) AND
   * when the org owner has hidden community-wide analytics (see
   * `communityAnalyticsHidden`).
   */
  dashboard: MemberDashboardData | null;
  /**
   * True when the org owner set `showMemberCommunityAnalytics=false`: the
   * community-WIDE analytics (hero totals, dashboard bands, the roster itself)
   * are withheld server-side (`dashboard:null`, `roster:[]`, `viewerStats:null`,
   * zeroed totals) — the client hides those surfaces but keeps the member's OWN
   * rank ("You're #N of M"). Absent/false → analytics shown (default). Optional
   * so cached/older payloads (which never carried it) read as "not hidden".
   *
   * Orthogonal to the peer-analytics rule: peer METRICS are withheld from
   * members ALWAYS, flag or no flag. This owner flag governs the COMMUNITY-WIDE
   * surfaces (totals + dashboard bands) and, as before, the member list.
   */
  communityAnalyticsHidden?: boolean;
}
