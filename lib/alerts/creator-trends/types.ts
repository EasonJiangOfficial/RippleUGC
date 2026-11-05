/**
 * Creator trend alerts — shared types.
 *
 * This module (and everything under `lib/alerts/creator-trends/`) carries NO
 * money: aggregates are views/likes/comments/cadence only, mirroring the
 * money-free discipline of `lib/community/dashboard/creators-health.ts`.
 * Both lenses (brand campaign-scoped, community all-content) evaluate the
 * SAME shapes — the lens only changes which posts feed the aggregates.
 *
 * Worker code imports from here (lib → worker is allowed); Next.js app code
 * must never import from `worker/` (CLAUDE.md rule).
 */

/** The 10 v1 alert type ids — plain strings in the DB (no Prisma enum, R16). */
export const CREATOR_TREND_ALERT_TYPES = [
  // Needs attention (negative)
  "MOMENTUM_DECLINE",
  "ENGAGEMENT_DECLINE",
  "CADENCE_COLLAPSE",
  "GOING_DORMANT",
  "AVG_VIEWS_DECLINE",
  // Wins (positive)
  "MOMENTUM_SURGE",
  "BREAKOUT_POST",
  "VIRAL_VELOCITY",
  "ENGAGEMENT_SURGE",
  "CONSISTENCY_MILESTONE",
] as const;

export type CreatorTrendAlertType = (typeof CREATOR_TREND_ALERT_TYPES)[number];

/** Stored severity (R4). UI grouping derives from the static group map. */
export type TrendAlertSeverity = "WIN" | "INFO" | "WARN";

/** UI grouping — derived from `alertType` via TREND_ALERT_GROUP (R4). */
export type TrendAlertGroup = "WINS" | "NEEDS_ATTENTION";

/**
 * One grouped video, with best-platform counts and its earliest post date.
 * Null counts coalesce to 0 at accumulation time.
 */
export interface TrendPostInput {
  /**
   * Representative `PlatformPost.id` — video identity for BREAKOUT_POST: each breakout post
   * keys its own alert row (the period gets a `#<postId>` suffix), so two
   * breakouts in one window never collapse into one alert.
   */
  postId: string;
  /** Best copy snapshot at or before now − 7 days; missing means unknown. */
  priorViewCount?: number | null;
  /** Every PlatformPost id of the video (the per-video alert identity). */
  videoPostIds?: string[];
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  postedAt: Date;
}

/** A ≤3-calendar-day-old post eligible for the BREAKOUT_POST rule. */
export interface BreakoutCandidatePost {
  postId: string;
  views: number;
  videoPostIds?: string[];
}

/** A post within the viral-velocity recency window (see viral-velocity.ts). */
export interface ViralCandidatePost {
  postId: string;
  videoPostIds?: string[];
  views: number;
  likeCount: number | null;
  commentCount: number | null;
  postedAt: Date;
}

/** Lifetime (date-unbounded) stats per creator, from the scoped account scan. */
export interface CreatorLifetimeStats {
  /** Total videos ever synced on the in-scope accounts. */
  lifetimeVideos: number;
  /** Most recent `postedAt` ever, lens-scoped; null when no posts exist. */
  lastPostedAt: Date | null;
}

/**
 * Per-creator window aggregates the pure evaluator consumes. All windows use
 * UTC start-of-day boundaries (the `utcDaysAgo` convention from
 * creators-health), so results are deterministic within a UTC day.
 */
export interface CreatorTrendAggregates {
  creatorId: string;
  /** Recent 7d window — `postedAt >= utcDaysAgo(6)`. */
  recentViews: number;
  recentInteractions: number; // likes + comments (R3)
  recentVideos: number;
  /** Prior 7d window — `utcDaysAgo(13) <= postedAt < utcDaysAgo(6)`. */
  priorViews: number;
  /**
   * Prior cohort views at now − 7d: the covered videos' average × priorVideos
   * (so AVG_VIEWS_DECLINE's prior average is the covered average); null when
   * prior-video coverage is below 80%.
   */
  priorViewsAtSameAge: number | null;
  priorInteractions: number;
  priorVideos: number;
  /** 30d window — `postedAt >= utcDaysAgo(29)`. */
  views30d: number;
  videos30d: number;
  /**
   * Posts in the 4 full weeks BEFORE the recent 7d window
   * (`utcDaysAgo(34) <= postedAt < utcDaysAgo(6)`) — the consistency baseline.
   */
  baselinePosts28d: number;
  /**
   * Consecutive UTC days with >= 1 post, counted backwards from today; a
   * streak is still "current" when today has no post yet (the morning UTC cron
   * runs before most posting), so counting may start at yesterday instead.
   */
  streakDays: number;
  /**
   * Every post ≤3 calendar days old (the BREAKOUT_POST recency window), with
   * its identity. The evaluator checks EACH against a baseline that excludes
   * the post itself, and emits one candidate per qualifying post.
   */
  breakoutCandidates: BreakoutCandidatePost[];
  viralCandidates: ViralCandidatePost[];
  /** Lifetime stats (date-unbounded, same lens scope). */
  lifetimeVideos: number;
  lastPostedAt: Date | null;
}

/** A fired alert candidate — pure output of the evaluator, pre-persistence. */
export interface CandidateAlert {
  creatorId: string;
  alertType: CreatorTrendAlertType;
  severity: TrendAlertSeverity;
  /**
   * Window label — part of the composite unique key (R7). BREAKOUT_POST
   * appends `#<postId>` so each breakout post is its own dedupe identity.
   */
  period: string;
  title: string;
  message: string;
  /** Metric snapshot used to render the card chip + interpolate copy. */
  context: Record<string, number | string | null>;
  cooldownDays: number;
  /**
   * Per-video alerts (BREAKOUT_POST / VIRAL_VELOCITY): every PlatformPost id
   * of the video. An existing row keyed on ANY of them is the same alert, so
   * a best-copy flip never opens a second one.
   */
  videoPostIds?: string[];
}

/** Serialized alert row for the API responses (ISO timestamp strings). */
export interface CreatorTrendAlertDTO {
  id: string;
  creatorId: string;
  creatorName: string | null;
  creatorImage: string | null;
  alertType: CreatorTrendAlertType;
  severity: TrendAlertSeverity;
  group: TrendAlertGroup;
  title: string;
  message: string;
  context: Record<string, number | string | null> | null;
  readAt: string | null;
  dismissedAt: string | null;
  lastTriggeredAt: string;
  createdAt: string;
}

/** List-endpoint response envelope (shared by brand + community routes). */
export interface CreatorTrendAlertListResponse {
  alerts: CreatorTrendAlertDTO[];
  unreadCount: number;
  total: number;
  page: number;
  limit: number;
}
