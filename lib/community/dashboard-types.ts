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
export type DashboardPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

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
 * (4) New members over time — BrandMembership.joinedAt bucketed per UTC day.
 * `cumulative` is the running member total for an area/line growth view.
 */
export interface NewMembersPoint {
  date: string; // YYYY-MM-DD (UTC)
  joined: number;
  cumulative: number;
}

/** Bundle of the four trend series returned by `aggregateTrends`. */
export interface TrendsData {
  window: DashboardWindow;
  viewsByPlatform: ViewsByPlatformPoint[];
  cadence: CadencePoint[];
  earnings: EarningsPoint[];
  newMembers: NewMembersPoint[];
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

/** Bundle of the four campaign visuals returned by `aggregateCampaigns`. */
export interface CampaignsData {
  performance: CampaignPerformanceRow[];
  creatorsPerCampaign: CreatorsPerCampaignRow[];
  brands: BrandBreakdownRow[];
  leaderboard: CampaignLeaderboardEntry[];
}

// ──────────────────────────── CONTENT / PLATFORM (13–15) ───────────────────

/**
 * (13) Top video. PlatformPost ordered by viewCount desc. `thumbnailUrl` is the
 * proxied (self-heal) URL or null → render a placeholder. `creatorName` is the
 * owning member; `permalink` deep-links the post when available.
 */
export interface TopVideo {
  platformPostId: string;
  platform: DashboardPlatform;
  thumbnailUrl: string | null; // proxied; null → placeholder
  caption: string | null;
  views: number;
  likes: number;
  comments: number;
  creatorId: string;
  creatorName: string | null;
  postedAt: string; // ISO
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

/** Bundle of the content/platform visuals returned by `aggregateContent`. */
export interface ContentData {
  topVideos: TopVideo[];
  platformViews: PlatformViewsSlice[];
  viewDistribution: ViewDistributionBucket[];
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
  campaigns: CampaignsData;
  content: ContentData;
  /** Per-member rollup for the members table (leader-only earnings). */
  members: CommunityMemberRowWithEarnings[];
  /** Views leaderboard (money-free) for the existing leaderboard component. */
  leaderboard: CommunityLeaderboardEntry[];
}
