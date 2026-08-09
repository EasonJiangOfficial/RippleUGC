/**
 * Types for the CREATOR-FACING community member view. NO money anywhere — these
 * shapes carry no earnings/pay/payout field BY DESIGN, and the aggregation that
 * fills them never reads a money column.
 *
 * PEER VISIBILITY (owner, 2026-08-08, TWO instructions — the full story lives
 * on {@link MemberLeaderboardEntry}, read it before changing any of this): the
 * member view first had its peer analytics removed, then was told it "shouldnt
 * just be a member list it should be the leaderboard", because a creator on a
 * brand campaign already sees exactly such a board. A member is now served a
 * VIEWS-RANKED leaderboard of their community plus their OWN stats.
 *
 * The line the product actually holds is MONEY, not performance. Peers share
 * rank / views / video count; NOBODY sees another creator's earnings. The rich
 * remainder of `MemberLeaderboardRow` (avg views, cadence, engagement,
 * followers, platforms, the video drill-down) is still COMPUTED server-side —
 * the viewer's own row and `viewerRank` come from the same ranked pass — but
 * only the VIEWER's row is serialized in full ({@link
 * MemberViewResponse.viewerStats}); peers are projected to
 * {@link MemberLeaderboardEntry}. Leaders are unaffected: their own
 * dashboards/leaderboards are separate routes.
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
 * STILL not the peer-visible shape: the ranked pass runs for the whole
 * community (it is what produces `viewerRank` and the community-wide totals),
 * but the ONLY row serialized to a member IN FULL is their OWN
 * (`MemberViewResponse.viewerStats`). Peers reach the browser as the narrower
 * {@link MemberLeaderboardEntry}. Adding a metric HERE therefore does NOT
 * expose it to peers — the peer entry is built from an explicit field allowlist
 * in `app/api/community/[communityId]/members-view/route.ts`, and the route's
 * DERIVED test bans every field on this row that the peer entry does not
 * declare, so a new metric is withheld from peers automatically.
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
 * A peer as a member sees them: a RANKED LEADERBOARD ROW carrying reach, but
 * NEVER money.
 *
 * ── TWO OWNER INSTRUCTIONS, IN ORDER (2026-08-08). Keep both; the second
 *    supersedes only half of the first. ─────────────────────────────────────
 *
 * (1) EARLIER, same day: "on student view can you remove them being able to see
 *     the other members analytics?" That is why this shape exists at all: the
 *     route used to serialize every peer's full metrics row, and this replaced
 *     it with an identity-only, NAME-sorted entry — no rank, no views, no
 *     order that carried a performance signal.
 *
 * (2) LATER, same day, on the creator-facing community view: "on the brand and
 *     communtiy side creator view into the community or brand there shouldnt
 *     just be a member list it should be the leaderboard". Challenged on it, he
 *     was specific: "are you sure? I swear if a creator hits through on a brand
 *     campaign what do they see then?"
 *
 *     He was right, and the product agrees with him. A creator on a
 *     BRAND-SPONSORED CAMPAIGN already sees a full peer leaderboard — rank,
 *     views, video count, engagement, and a per-peer video drill-down — via
 *     `components/campaigns/CampaignCreatorLeaderboard.tsx` and
 *     `lib/campaigns/creator-leaderboard/types.ts` (`CampaignCreatorRow`).
 *     Creator-to-creator PERFORMANCE visibility is therefore an established,
 *     shipped property of this product, and (1) had over-corrected by
 *     withholding it here specifically.
 *
 * ── SO WHAT IS THE ACTUAL PRIVACY LINE? MONEY. ──────────────────────────────
 *
 * `CampaignCreatorRow` states the real invariant: "NO money anywhere — the API
 * never sends earnings for ANY creator and this view renders none." That is the
 * boundary this product holds. Views/videos/rank are SHARED between creators;
 * earnings are NOT, ever, for anybody but yourself. This shape therefore has no
 * money field, the aggregation that fills it reads no money column, and
 * `MemberViewResponse` as a whole is asserted money-free by a derived test.
 *
 * ── WHAT (1) STILL BUYS, AND WHY THIS IS NOT A WHOLESALE RESTORE ────────────
 *
 * The peer row was NOT reverted to `MemberLeaderboardRow`. It carries exactly
 * the fields the shared leaderboard actually RENDERS, and not one byte more —
 * because "shipped but hidden" is not privacy (the removal was done at the
 * SERVER for exactly that reason). Deliberately still withheld from peers:
 *
 *   platforms · avgViews · engagementRate  no creator-facing community surface
 *                                          renders them for a PEER
 *   postsPerWeek (cadence) · followers     NOT exposed peer-to-peer even by the
 *                                          brand campaign board — no precedent
 *   videos[]                               the per-peer video drill-down. The
 *                                          brand board HAS it, so it is
 *                                          available as a follow-up, but the
 *                                          ask was "it should be the
 *                                          leaderboard", and every peer's
 *                                          thumbnails is a large payload for a
 *                                          surface with no expander.
 *
 * The viewer's OWN row keeps everything, as it always did — see
 * {@link MemberViewResponse.viewerStats}.
 */
export interface MemberLeaderboardEntry {
  /**
   * 1-based rank by total views (desc), positional within the ranked pass.
   * Restored by (2); the list is VIEWS-ordered again, not name-ordered.
   */
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  /** Total cross-platform reach. The leaderboard's primary metric. */
  totalViews: number;
  /** De-duped video count (cross-posted videos count once via UnifiedVideo). */
  videoCount: number;
  /** True for exactly one entry: the creator viewing the leaderboard ("you"). */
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
   * The community LEADERBOARD the member may see: VIEWS-ranked, with their own
   * entry flagged, carrying reach but no money (see {@link MemberLeaderboardEntry}
   * for the two owner instructions that produced this shape and the
   * brand-campaign-board precedent it matches).
   *
   * Renamed from `roster` when it became a leaderboard again — the key names
   * what it IS. Empty when the owner has hidden community-wide analytics (see
   * `communityAnalyticsHidden`), exactly as before.
   */
  leaderboard: MemberLeaderboardEntry[];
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
   * community-WIDE analytics (hero totals, dashboard bands, the leaderboard
   * itself) are withheld server-side (`dashboard:null`, `leaderboard:[]`, `viewerStats:null`,
   * zeroed totals) — the client hides those surfaces but keeps the member's OWN
   * rank ("You're #N of M"). Absent/false → analytics shown (default). Optional
   * so cached/older payloads (which never carried it) read as "not hidden".
   *
   * Orthogonal to the peer-analytics rule: peer METRICS are withheld from
   * members ALWAYS, flag or no flag. This owner flag governs the COMMUNITY-WIDE
   * surfaces (totals + dashboard bands) and, as before, the member list.
   */
  communityAnalyticsHidden?: boolean;
  /**
   * The stable BLOCK KEYS this org's manager has switched off for members
   * (owner, 2026-08-08: *"allow managers to turn off or on what blocks students
   * see"*). Sorted, allowlisted to `MEMBER_BLOCK_KEYS`, and resolved by the ONE
   * shared reconciler `resolveHiddenMemberBlocks` (lib/org/member-blocks.ts), so
   * the legacy coarse `showMemberCommunityAnalytics=false` shows up here as all
   * five analytics keys — one list, one precedence rule.
   *
   * It carries KEYS, never data: the hidden blocks' data is ABSENT from this
   * payload (`dashboard.hero`/`trends`/`content` keys omitted, `leaderboard: []`,
   * `viewerStats: null`, community totals zeroed) because the aggregations that
   * fill them never run. This field exists so the client can tell "hidden by
   * the manager" apart from "genuinely empty" and render nothing instead of a
   * misleading "No members yet" empty state. Optional so cached/older payloads
   * (which never carried it) read as "nothing hidden".
   */
  hiddenBlocks?: string[];
}
