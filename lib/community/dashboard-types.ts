/**
 * Named TS types for the redesigned community-LEADER dashboard (16 visuals).
 *
 * These are the EXACT serialized shapes the data modules under
 * `lib/community/dashboard/{trends,creators-health,campaigns,content}.ts`
 * return and the API (`app/api/community/dashboard/route.ts`) emits. Client
 * chart components import them from here (NOT the `@/lib/community` barrel,
 * which drags server-only/ioredis into the browser bundle and breaks
 * `next build`).
 *
 * Money rules (UNCHANGED): earnings are read-only METRICS, leader path only.
 * Every type below that carries earnings is leader-scoped and must never reach
 * the member-facing path. All numeric fields are already serialized from
 * Prisma.Decimal via `toNum` at the boundary — no Decimal leaks to the client.
 *
 * Conventions shared by every aggregation:
 *  - Group by member `userId` across ALL their campaigns/brands (community is a
 *    layer above brands — never a single campaignId).
 *  - Coalesce null views/earnings/engagement to 0 (totals never NaN).
 *  - Views/videos source from `PlatformPost` (all synced content across each
 *    member's connected accounts), NOT ScheduledPost — see lib/brand-view-stats.
 *  - Accept a `DashboardWindow` (30d / 90d) where a window applies.
 *
 * See docs/plans/community-dashboard.md.
 */

import type {
  CommunityMemberRowWithEarnings,
  CommunityLeaderboardEntry,
} from "./types";

/** Platform discriminator used across every platform-split visual. */
export type DashboardPlatform =
  | "INSTAGRAM"
  | "TIKTOK"
  | "YOUTUBE"
  | "FACEBOOK";

/** Trends window for the time-series visuals (hero deltas use a fixed 30d). */
export type DashboardWindow = "30d" | "90d";

// ───────────────────────────── HERO KPIs ─────────────────────────────────

/**
 * (16) Period-over-period delta for one hero KPI. `current` is the trailing
 * 30d total, `previous` the 30d before that, `deltaPct` the rounded percent
 * change (null when `previous` is 0 → "new", avoids divide-by-zero). `direction`
 * drives the ▲/▼/— affordance.
 */
export interface KpiDelta {
  current: number;
  previous: number;
  /** Rounded percent change vs previous period; null when previous === 0. */
  deltaPct: number | null;
  direction: "up" | "down" | "flat";
}

/**
 * Hero KPI row: all-time totals plus the 30d-vs-prior-30d delta on each. Views
 * + videos come from PlatformPost; earnings from the pay-snapshot path; members
 * from BrandMembership.joinedAt.
 */
export interface HeroKpis {
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
  totalEarnings: number;
  deltas: {
    members: KpiDelta;
    videos: KpiDelta;
    views: KpiDelta;
    earnings: KpiDelta;
  };
}

// ─────────────────────────────── TRENDS (1–4) ─────────────────────────────

/**
 * (1) Views over time, STACKED BY PLATFORM. One row per UTC day in the window
 * (zero-seeded for a continuous x-axis). Per-platform PlatformPost.viewCount
 * bucketed by `postedAt` day; `total` is the row sum (tooltip convenience).
 */
export interface ViewsByPlatformPoint {
  date: string; // YYYY-MM-DD (UTC)
  INSTAGRAM: number;
  TIKTOK: number;
  YOUTUBE: number;
  FACEBOOK: number;
  total: number;
}

/** (2) Posting cadence — PlatformPost count per UTC day (zero-seeded). */
export interface CadencePoint {
  date: string; // YYYY-MM-DD (UTC)
  posts: number;
}

/**
 * (3) Earnings over time — accrued earnings (PlatformPost pay snapshot) summed
 * per UTC day by `postedAt` (zero-seeded). Leader-only.
 */
export interface EarningsPoint {
  date: string; // YYYY-MM-DD (UTC)
  earnings: number;
}

/**
 * (3b — BRAND variant) Engagement rate over time — per-UTC-day
 * (likes + comments) ÷ views across the posts POSTED that day (zero-seeded).
 * `rate` is a fraction (multiply by 100 for %), 0 when the day's `views` is 0
 * (never NaN/Infinity). Rendered by the brand Trends band only; the community
 * dashboard ignores the series (its per-creator engagement visual stands).
 */
export interface EngagementRatePoint {
  date: string; // YYYY-MM-DD (UTC)
  views: number;
  interactions: number; // likes + comments
  rate: number; // interactions / views, 0 when views === 0
}

/**
 * (4) New members over time — BrandMembership.joinedAt bucketed per UTC day.
 * `cumulative` is the running member total for an area/line growth view.
 */
export interface NewMembersPoint {
  date: string; // YYYY-MM-DD (UTC)
  joined: number;
  cumulative: number;
}

/**
 * All-time context for the trend cards' EMPTY states. Presentation only: no
 * series, no maths, nothing any chart plots. It exists so an empty chart can
 * tell the creator WHY it is empty — "you have never posted" and "you posted,
 * just not in these dates" look identical without it, and that ambiguity read
 * as a broken feature twice (owner, 2026-08-23).
 *
 * Scoped identically to the windowed series, so the two can never disagree.
 */
export interface TrendsLifetime {
  /**
   * ISO instant of the most recent published post in scope, or null when
   * nothing has ever been published. Null IS the "never published" signal:
   * `PlatformPost.postedAt` is non-null, so a scoped row is always a
   * published post and a separate count would say nothing extra.
   */
  lastPostedAt: string | null;
}

/** Bundle of the trend series returned by `aggregateTrends`. */
export interface TrendsData {
  window: DashboardWindow;
  viewsByPlatform: ViewsByPlatformPoint[];
  cadence: CadencePoint[];
  earnings: EarningsPoint[];
  /**
   * Per-day engagement rate (brand Trends band). Optional so pre-existing
   * payload fixtures/clients without the series stay valid; `aggregateTrends`
   * always populates it.
   */
  engagementRate?: EngagementRatePoint[];
  newMembers: NewMembersPoint[];
  /**
   * All-time context for the EMPTY states (see {@link TrendsLifetime}).
   * Optional so pre-existing payload fixtures and the member-view path stay
   * valid; `aggregateTrends` always populates it.
   */
  lifetime?: TrendsLifetime;
}

// ─────────────────────────── CREATORS HEALTH (5–8) ────────────────────────

/**
 * (5) Active vs dormant split. A member is "active" when their last
 * PlatformPost.postedAt is within `activeWindowDays` (default 30). Counts feed a
 * donut/segmented bar; `total` === active + dormant.
 */
export interface ActivitySplit {
  activeWindowDays: number;
  active: number;
  dormant: number;
  total: number;
}

/**
 * (6) Engagement rate per member: (likes + comments) / views from PlatformPost,
 * across all their content. `rate` is a fraction (0–1+, multiply by 100 for %);
 * 0 when the member has no views. Sorted desc by the data module.
 */
export interface EngagementRow {
  creatorId: string;
  name: string | null;
  image: string | null;
  views: number;
  interactions: number; // likes + comments
  rate: number; // interactions / views, 0 when views === 0
}

/**
 * (7) Momentum / most-improved: per member, summed PlatformPost views in the
 * last 7d vs the prior 7d (bucketed by postedAt). `deltaPct` null when the prior
 * window was 0 (treated as brand-new momentum). Sorted by absolute movement.
 */
export interface MomentumRow {
  creatorId: string;
  name: string | null;
  image: string | null;
  recentViews: number; // last 7d
  priorViews: number; // the 7d before that
  delta: number; // recent - prior
  deltaPct: number | null; // null when priorViews === 0
  direction: "up" | "down" | "flat";
}

/**
 * (8) Avg views per video per member = totalViews / videoCount (de-duped video
 * count from aggregateMemberViewStats). 0 when the member has no videos. Sorted
 * desc by the data module.
 */
export interface AvgViewsRow {
  creatorId: string;
  name: string | null;
  image: string | null;
  totalViews: number;
  videoCount: number;
  avgViews: number; // totalViews / videoCount, 0 when videoCount === 0
}

/** Bundle of the four creator-health visuals returned by `aggregateCreatorsHealth`. */
export interface CreatorsHealthData {
  activity: ActivitySplit;
  engagement: EngagementRow[];
  momentum: MomentumRow[];
  avgViews: AvgViewsRow[];
}

// ───────────────────────────── CAMPAIGNS (9–12) ───────────────────────────

/**
 * (9) Per-campaign performance. A campaign's attributed posts = ScheduledPost in
 * that campaign whose published PostTarget links a PlatformPost; views sum that
 * PlatformPost.viewCount, earnings sum the pay snapshot. Grouped by campaign
 * NAME across members (the leader places creators into named campaigns).
 */
export interface CampaignPerformanceRow {
  campaign: string; // campaign name
  views: number;
  videos: number;
  earnings: number; // leader-only
  creatorCount: number; // distinct creators attributed to this campaign
}

/** (10) Distinct creators per campaign (bar). Derived from CampaignPerformanceRow. */
export interface CreatorsPerCampaignRow {
  campaign: string;
  creatorCount: number;
}

/**
 * (11) Brand breakdown — the brands members work with (distinct brand names
 * across members' brand-linked campaigns) with each brand's total views +
 * earnings rolled up across its attributed posts. Leader-only (earnings).
 */
export interface BrandBreakdownRow {
  brand: string; // brand name
  views: number;
  earnings: number;
  creatorCount: number; // distinct members working with this brand
}

/**
 * (12) Campaign leaderboard — campaigns ranked by views OR earnings. Same source
 * as (9); `rank` is 1-based on the chosen metric (the module ranks by views and
 * exposes earnings so the client can re-sort without a refetch).
 */
export interface CampaignLeaderboardEntry {
  rank: number;
  campaign: string;
  views: number;
  earnings: number;
  videos: number;
}

/**
 * One creator's contribution to a SINGLE brand's campaign — the brand-dashboard
 * lens (visuals 9–10, brand variant). Sourced from the PlatformPost-backed member
 * rollup (`aggregateMembers`/`aggregateMemberEarnings`), the SAME populated source
 * the hero KPIs + members table read — NOT the ScheduledPost attribution lane
 * (empty for a brand whose creators sync content rather than Ripple-schedule it).
 * `views`/`videos` are this brand's scoped reach; `earnings` the brand's accrued
 * spend on this creator. Money is brand-allowed.
 */
export interface BrandCampaignCreatorRow {
  creatorId: string;
  name: string | null;
  image: string | null;
  views: number;
  videos: number;
  earnings: number;
}

/**
 * A brand's SINGLE-campaign performance, for the brand analytics dashboard only.
 * A brand owns ONE campaign (vs. a community's many), so the brand variant of the
 * Campaigns band reframes "per-campaign across all members (top 8)" as THIS
 * campaign's per-creator performance, sourced from PlatformPost (populated) rather
 * than the empty ScheduledPost attribution lane. `undefined` on the community
 * payload (community keeps its multi-campaign visuals 9–12 unchanged).
 */
export interface BrandCampaignData {
  /** The brand's campaign display name, or null when none is named yet. */
  campaignName: string | null;
  /** Total brand-scoped reach across all the brand's creators. */
  totalViews: number;
  /** Total de-duped brand-scoped videos across all the brand's creators. */
  totalVideos: number;
  /** Per-creator rows, sorted by views desc. */
  byCreator: BrandCampaignCreatorRow[];
}

/** Bundle of the four campaign visuals returned by `aggregateCampaigns`. */
export interface CampaignsData {
  performance: CampaignPerformanceRow[];
  creatorsPerCampaign: CreatorsPerCampaignRow[];
  brands: BrandBreakdownRow[];
  leaderboard: CampaignLeaderboardEntry[];
  /**
   * Brand-dashboard only: the single-campaign per-creator rollup (PlatformPost-
   * backed). Set ONLY when `buildOrgDashboard` runs with `scope: "brand"`; the
   * community payload leaves it `undefined` (its multi-campaign visuals stand).
   */
  brandCampaign?: BrandCampaignData;
}

// ──────────────────────────── CONTENT / PLATFORM (13–15) ───────────────────

/**
 * (13) Top video. PlatformPost ordered by viewCount desc. `thumbnailUrl` is the
 * proxied (self-heal) URL or null → render a placeholder. `creatorName` is the
 * owning member; `permalink` deep-links the post when available.
 */
export interface TopVideo {
  /** PlatformPost ROW id (DB PK) — keys the brand thumbnail self-heal
   *  endpoint (GET /api/brand/posts/[id]/thumbnail). Distinct from
   *  `platformPostId`, the platform's EXTERNAL id. */
  postId: string;
  platformPostId: string;
  platform: DashboardPlatform;
  thumbnailUrl: string | null; // proxied; null → placeholder
  /** Canonical post URL captured at sync time (PlatformPost.permalinkUrl).
   *  Preferred over URL construction — see lib/platform-display (B3). */
  permalinkUrl: string | null;
  caption: string | null;
  views: number;
  likes: number;
  comments: number;
  creatorId: string;
  creatorName: string | null;
  /** Handle of the CONNECTED ACCOUNT the post went out on (e.g. "wheeleralex"
   *  — no @). Null for legacy rows with no stored username. */
  username: string | null;
  /** Owning member's email — shown on the brand ranked-row layout so a brand
   *  can tell same-named creators apart. Null when the caller didn't resolve
   *  emails (community surfaces omit it). OPTIONAL because the creator-facing
   *  per-campaign analytics payload STRIPS the key entirely (a peer's email
   *  must never even appear as a field on that surface — see
   *  `lib/campaigns/creator-analytics/aggregate.ts`). */
  creatorEmail?: string | null;
  postedAt: string; // ISO
  /** PER-CREATOR routes only: the video's best shares over the platform
   *  copies whose platform reports shares; null when none does (YouTube).
   *  Every count on a video is its best platform, never the sum (owner
   *  2026-11-03): `views`, `likes` and `comments` are each the max over the
   *  copies (lib/org/video-group.ts, and rankDedupedVideos on the dashboards). */
  shares?: number | null;
  /** PER-CREATOR routes only: the best saves over the copies whose platform
   *  reports saves; null when none does (YouTube, TikTok). */
  saves?: number | null;
  /** EVERY platform this video was posted to (every copy of the same video,
   *  lib/org/video-group.ts), in dashboard display order. Always includes
   *  `platform`. */
  platforms?: DashboardPlatform[];
}

/**
 * (14) Views by platform (donut). Sum PlatformPost.viewCount by platform with a
 * `pct` of the grand total (0 when total is 0) for labels/legend.
 */
export interface PlatformViewsSlice {
  platform: DashboardPlatform;
  views: number;
  videos: number;
  pct: number; // share of total views, 0–100, rounded
}

/**
 * (15) View-distribution histogram. Fixed log-ish buckets of PlatformPost
 * viewCount; `label` is the human range (e.g. "1K–10K"), `count` the number of
 * posts in the bucket. `min`/`max` define the bucket bounds (max null = open).
 */
export interface ViewDistributionBucket {
  label: string;
  min: number;
  max: number | null; // null = open-ended top bucket
  count: number;
}

/**
 * Posted-VIDEO COUNT per platform (the count companion to {@link PlatformViewsSlice}).
 * `videos` is the DE-DUPED count within each platform (a UnifiedVideo posted twice
 * to the same platform counts once); the combined total de-dupes across platforms
 * too (one cross-posted UnifiedVideo = ONE combined video). `pct` is this
 * platform's share of the (non-deduped) per-platform sum for a 100%-summing legend.
 */
export interface PlatformVideosSlice {
  platform: DashboardPlatform;
  videos: number;
  pct: number; // share of the per-platform video sum, 0–100, rounded
}

/** Bundle of the content/platform visuals returned by `aggregateContent`. */
export interface ContentData {
  topVideos: TopVideo[];
  platformViews: PlatformViewsSlice[];
  viewDistribution: ViewDistributionBucket[];
  /**
   * Posted-video COUNT per platform + the de-duped combined total. Additive and
   * always populated; the brand dashboard renders it as a dedicated tile, the
   * community dashboard ignores it (copy unchanged).
   */
  platformVideos: PlatformVideosSlice[];
  /** De-duped combined video count across all platforms (one UnifiedVideo = 1). */
  totalVideosDeduped: number;
}

// ───────────────────── TOP-VIDEOS · range + pagination ─────────────────────

/**
 * Time-range preset for the brand Top-Videos control. `day`/`week`/`month` are
 * trailing windows ending "now" (last 24h / 7d / 30d, by `postedAt`); `all` is
 * the all-time default (matches the dashboard payload's top-videos behavior);
 * `custom` pairs with an explicit `start`/`end` ISO date range.
 */
export type TopVideosRange = "day" | "week" | "month" | "all" | "custom";

/**
 * Sort order for the brand Top-Videos control. `views` is the default ranked
 * order (views desc — the original behavior, byte-identical when the param is
 * omitted); `recent` re-orders the SAME de-duped list by the representative's
 * `postedAt` desc. De-dup and representative selection are identical under
 * both sorts — only the ORDER of the list changes.
 */
export type TopVideosSort = "views" | "recent";

/**
 * Sort keys for the PER-CREATOR top-videos routes (community + brand). A
 * superset of {@link TopVideosSort}: the dashboard routes keep accepting only
 * `views | recent`. Non-`recent` keys rank the video's total desc, then
 * first-posted desc, then the representative post `id` asc (total order →
 * stable offset pagination); `recent` is first-posted desc.
 */
export type CreatorVideosSort =
  | "recent"
  | "views"
  | "likes"
  | "comments"
  | "shares"
  | "saves";

/**
 * One campaign option for the Top Videos / Latest Posts campaign filter
 * (owner 2026-07-28: "sorting by campaign" on every shared instance of those
 * cards). `id` is the Campaign PK passed as `?campaignId=`; `name` is the
 * human label in the dropdown.
 */
export interface DashboardCampaignOption {
  id: string;
  name: string;
}

/**
 * A paginated, range-filtered slice of the brand's top videos (by views, de-duped
 * per UnifiedVideo). Returned by `GET /api/brand/top-videos`. `nextOffset` is the
 * cursor for the next "Show more" batch (null when the range is exhausted); `total`
 * is the de-duped count across the whole range so the UI can show "N of M".
 */
export interface TopVideosPage {
  videos: TopVideo[];
  /** Offset to pass back as `?offset=` for the next batch; null when exhausted. */
  nextOffset: number | null;
  /** Total de-duped videos in the selected range (across all pages). */
  total: number;
  /** The range the server actually resolved (echoes the request for the client). */
  range: TopVideosRange;
}

// ─────────────────────── TOP-CREATORS · range + pagination ─────────────────

/**
 * One creator in the brand dashboard's TOP CREATORS section — ranked by views
 * within a selected range. Sourced from the brand-scoped PlatformPost set
 * (de-duped per UnifiedVideo), so `videos` is this brand's de-duped reach for the
 * creator in the range and `views` their total in-range reach. Money-free by
 * design (the ranking is a performance metric; per-creator spend already lives in
 * the creators leaderboard).
 */
/** One connected-account handle shown on a Top-Creators row (brand-scoped). */
export interface TopCreatorAccount {
  platform: DashboardPlatform;
  /** Account handle without the "@". */
  username: string;
  /**
   * Server-resolved public profile URL (new tab) or null. Built via
   * `buildProfileUrlMap` so YouTube uses the channel id and TikTok the real
   * @handle (the stored `username` 404s for both). Optional: ranking-only
   * callers omit it.
   */
  profileUrl?: string | null;
}

export interface TopCreator {
  creatorId: string;
  name: string | null;
  /** Creator's email — disambiguates same-named creators on the brand row. */
  email: string | null;
  image: string | null;
  views: number;
  videos: number;
  /** The creator's connected accounts on THIS brand's campaigns (deduped per
   *  platform+handle, deterministic platform order) — rendered as the
   *  platform-icon + @handle row. */
  accounts: TopCreatorAccount[];
}

/**
 * A paginated, range-filtered slice of the brand's top creators (by views).
 * Returned by `GET /api/brand/top-creators`. Mirrors {@link TopVideosPage}:
 * `nextOffset` is the "Show more" cursor (null when exhausted); `total` is the
 * deduped creator count across the whole range.
 */
export interface TopCreatorsPage {
  creators: TopCreator[];
  /** Offset to pass back as `?offset=` for the next batch; null when exhausted. */
  nextOffset: number | null;
  /** Total creators with in-range activity (across all pages). */
  total: number;
  /** The range the server actually resolved (echoes the request). */
  range: TopVideosRange;
}

// ──────────────────── CREATOR-SHARE DONUTS (brand band) ────────────────────

/**
 * Platform discriminator for the creator-share band. Historically this was
 * the only platform union that included Facebook; {@link DashboardPlatform}
 * now carries all four platforms too, so this is an alias kept for the
 * band's existing imports.
 */
export type CreatorSharePlatform = DashboardPlatform;

/** Stable render/aggregation order for the per-platform views cards. */
export const CREATOR_SHARE_PLATFORMS: readonly CreatorSharePlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

/**
 * One creator's ALL-TIME rollup for the creator-share donuts. Mixed dedup by
 * design (mirrors the dashboard-wide conventions):
 *  - `videos` + `totalViews` are DE-DUPED per UnifiedVideo (a cross-posted
 *    video is ONE video, its reach counted once on its best-viewed copy) —
 *    same rule as the hero totals and Top Creators.
 *  - `viewsByPlatform` is the RAW per-platform sum — a platform's donut counts
 *    that platform's posts, so a cross-post contributes to EVERY platform it
 *    was posted on (the per-platform numbers intentionally exceed
 *    `totalViews` when creators cross-post).
 *  - `engagement` is raw likes + comments across every copy (each platform's
 *    interactions are distinct events — same rule as creators-health).
 */
export interface CreatorShareRollup {
  creatorId: string;
  name: string | null;
  videos: number;
  totalViews: number;
  engagement: number;
  viewsByPlatform: Record<CreatorSharePlatform, number>;
}

/**
 * Payload of `GET /api/brand/creator-shares` — every creator with ≥1
 * brand-scoped post (the client ranks Top 10 + Others per metric).
 * `postsByPlatform` carries brand-wide POST counts so the client hides a
 * platform's card when that platform has zero posts (a platform with posts
 * but zero views still shows, as an empty state).
 */
export interface CreatorSharesData {
  creators: CreatorShareRollup[];
  postsByPlatform: Record<CreatorSharePlatform, number>;
}

// ───────────────────────── LATEST POSTS · pagination ───────────────────────

/**
 * One row in the brand dashboard's LATEST POSTS section — a single
 * PlatformPost, newest first. NOT de-duped per UnifiedVideo, by design: a
 * video cross-posted to IG + TikTok appears as TWO rows (one per platform
 * copy) — this feed shows posting ACTIVITY, while the Top-Videos card owns
 * the de-duped per-video ranking.
 */
export interface LatestPost {
  /** PlatformPost row id - keys the lens-scoped thumbnail-heal endpoint. */
  postId: string;
  platformPostId: string;
  /** Stored platform permalink (post-or-nothing click-throughs), or null. */
  permalinkUrl: string | null;
  platform: DashboardPlatform;
  /** Handle of the connected account the post went out on (no "@"). Null for
   *  legacy rows with no stored username. */
  username: string | null;
  caption: string | null;
  thumbnailUrl: string | null; // proxied; null → placeholder
  views: number;
  likes: number;
  postedAt: string; // ISO
}

/**
 * A paginated slice of the brand's latest posts (postedAt desc). Returned by
 * `GET /api/brand/latest-posts`. Mirrors {@link TopVideosPage}: `nextOffset`
 * is the "View All"/"Show more" cursor (null when exhausted); `total` is the
 * RAW (non-de-duped) brand-scoped post count across all pages — it feeds the
 * "(N total)" card header.
 */
export interface LatestPostsPage {
  posts: LatestPost[];
  /** Offset to pass back as `?offset=` for the next batch; null when exhausted. */
  nextOffset: number | null;
  /** Total brand-scoped posts (raw rows, not de-duped) across all pages. */
  total: number;
}

// ─────────────────────────── FULL API RESPONSE ────────────────────────────

/**
 * The complete redesigned dashboard payload. Supersedes the old flat
 * {totalMembers, totalVideos, totalViews, members, leaderboard, timeSeries}
 * shape. `members` + `leaderboard` are retained for the table + the existing
 * leaderboard component; the 16 visuals live under their grouped bundles.
 */
export interface CommunityDashboardData {
  communityName: string;
  window: DashboardWindow;
  hero: HeroKpis;
  trends: TrendsData;
  creators: CreatorsHealthData;
  /**
   * Campaigns bundle (9–12). BRAND scope always populates this (the
   * single-campaign `brandCampaign` rollup lives here). COMMUNITY scope
   * OMITS it entirely — `buildOrgDashboard` no longer runs the per-campaign
   * `ScheduledPost` aggregation for community orgs (owner 2026-07-17: "there
   * are multiple campaigns that a creator in the community is linked to. Not
   * just one campaign" — the community UI dropped the Campaigns band for the
   * same reason; see `app/community/dashboard/charts/DashboardCharts.tsx`).
   */
  campaigns?: CampaignsData;
  content: ContentData;
  /** Per-member rollup for the members table (leader-only earnings). */
  members: CommunityMemberRowWithEarnings[];
  /** Views leaderboard (money-free) for the existing leaderboard component. */
  leaderboard: CommunityLeaderboardEntry[];
}
