/**
 * Creator trend alerts — the v1 catalog (single source of truth for
 * thresholds, severity/group maps, periods, cooldowns, inverse pairs, and the
 * coach-like copy templates). Money-free by construction.
 *
 * v1 thresholds are CODE CONSTANTS (R14) — per-org configuration is v2.
 * Alert type ids are plain strings (no Prisma enum) so new types need no
 * migration (R16).
 */
import type {
  CreatorTrendAlertType,
  TrendAlertGroup,
  TrendAlertSeverity,
} from "./types";

/**
 * Default threshold object — shipped verbatim from the metrics design (§3.3).
 * Percent-style fields: `declineThreshold`/`surgeThreshold` are ratio×100
 * (60 → fire below 0.6; 200 → fire at/above 2.0); `minEngagementRate` and
 * `minPriorRate` are engagement-rate percents (0.5 → 0.005).
 * `consistencyStreak.altWindow14Days` is recorded but DEFERRED (R15) — v1
 * implements only the 7-consecutive-days rule.
 */
export const DEFAULT_THRESHOLDS = {
  momentumDecline: { minPriorViews: 100, declineThreshold: 60, cooldownDays: 7 },
  engagementDecline: { minEngagementRate: 0.5, minSampleViews: 500, cooldownDays: 7 },
  cadenceCollapse: { minPriorCadence: 0.28, minDropMultiplier: 2.5, cooldownDays: 14 },
  goingDormant: { activeWindowDays: 30, minLifetimeVideos: 5, cooldownDays: 30 },
  avgViewsDecline: { minPriorAvgViews: 500, declineThreshold: 65, cooldownDays: 7 },
  momentumSurge: { minPriorViews: 50, surgeThreshold: 200, cooldownDays: 7 },
  breakoutPost: { minCreatorAvg: 100, breakoutMultiplier: 3.0, recencyDays: 3, cooldownDays: 7 },
  engagementSurge: { minPriorRate: 1.0, surgeMultiplier: 1.5, minSampleViews: 200, cooldownDays: 7 },
  consistencyStreak: { minBaselineWeekly: 2, consecutiveDays: 7, altWindow14Days: 3, cooldownDays: 30 },
} as const;

export type TrendThresholds = typeof DEFAULT_THRESHOLDS;

/**
 * Rule constants that live OUTSIDE the threshold object (they are part of the
 * fire conditions in §3 but not org-tunable in the v1 config shape).
 */
export const RULE_CONSTANTS = {
  /** ENGAGEMENT_DECLINE fires when currentRate / priorRate < this ratio. */
  engagementDeclineRatio: 0.5,
  /** ENGAGEMENT_SURGE absolute floor — currentRate must also be >= 1.5%. */
  engagementSurgeMinCurrentRate: 0.015,
  /** CADENCE_COLLAPSE only fires when the recent pace is at/below 0.5/day. */
  cadenceCollapseMaxRecentPerDay: 0.5,
  /** CADENCE_COLLAPSE skip guard: creators with <= 1 lifetime post. */
  cadenceCollapseMinLifetimePosts: 2,
} as const;

/** Stored severity per type (R4). */
export const TREND_ALERT_SEVERITY: Record<CreatorTrendAlertType, TrendAlertSeverity> = {
  MOMENTUM_DECLINE: "WARN",
  ENGAGEMENT_DECLINE: "INFO",
  CADENCE_COLLAPSE: "WARN",
  GOING_DORMANT: "WARN",
  AVG_VIEWS_DECLINE: "INFO",
  MOMENTUM_SURGE: "WIN",
  BREAKOUT_POST: "WIN",
  ENGAGEMENT_SURGE: "WIN",
  CONSISTENCY_MILESTONE: "INFO",
};

/** UI group per type (R4) — wins vs needs-attention. */
export const TREND_ALERT_GROUP: Record<CreatorTrendAlertType, TrendAlertGroup> = {
  MOMENTUM_DECLINE: "NEEDS_ATTENTION",
  ENGAGEMENT_DECLINE: "NEEDS_ATTENTION",
  CADENCE_COLLAPSE: "NEEDS_ATTENTION",
  GOING_DORMANT: "NEEDS_ATTENTION",
  AVG_VIEWS_DECLINE: "NEEDS_ATTENTION",
  MOMENTUM_SURGE: "WINS",
  BREAKOUT_POST: "WINS",
  ENGAGEMENT_SURGE: "WINS",
  CONSISTENCY_MILESTONE: "WINS",
};

/**
 * Evaluation-window label per type — part of the composite unique key
 * (`@@unique([brandId, creatorId, alertType, period])`, R7). Week-over-week
 * rules are "7d"; dormancy watches the 30d activity window.
 */
export const TREND_ALERT_PERIOD: Record<CreatorTrendAlertType, string> = {
  MOMENTUM_DECLINE: "7d",
  ENGAGEMENT_DECLINE: "7d",
  CADENCE_COLLAPSE: "7d",
  GOING_DORMANT: "30d",
  AVG_VIEWS_DECLINE: "7d",
  MOMENTUM_SURGE: "7d",
  BREAKOUT_POST: "7d",
  ENGAGEMENT_SURGE: "7d",
  CONSISTENCY_MILESTONE: "7d",
};

/** Re-fire suppression window per type (R9 — layered on the upsert dedupe). */
export const TREND_ALERT_COOLDOWN_DAYS: Record<CreatorTrendAlertType, number> = {
  MOMENTUM_DECLINE: DEFAULT_THRESHOLDS.momentumDecline.cooldownDays,
  ENGAGEMENT_DECLINE: DEFAULT_THRESHOLDS.engagementDecline.cooldownDays,
  CADENCE_COLLAPSE: DEFAULT_THRESHOLDS.cadenceCollapse.cooldownDays,
  GOING_DORMANT: DEFAULT_THRESHOLDS.goingDormant.cooldownDays,
  AVG_VIEWS_DECLINE: DEFAULT_THRESHOLDS.avgViewsDecline.cooldownDays,
  MOMENTUM_SURGE: DEFAULT_THRESHOLDS.momentumSurge.cooldownDays,
  BREAKOUT_POST: DEFAULT_THRESHOLDS.breakoutPost.cooldownDays,
  ENGAGEMENT_SURGE: DEFAULT_THRESHOLDS.engagementSurge.cooldownDays,
  CONSISTENCY_MILESTONE: DEFAULT_THRESHOLDS.consistencyStreak.cooldownDays,
};

/**
 * Inverse pairs (R9): when one side fires, the other side's ACTIVE
 * (non-dismissed) row is auto-dismissed — a creator can't be simultaneously
 * surging and declining on the same metric.
 */
export const TREND_ALERT_INVERSE: Partial<
  Record<CreatorTrendAlertType, CreatorTrendAlertType>
> = {
  MOMENTUM_SURGE: "MOMENTUM_DECLINE",
  MOMENTUM_DECLINE: "MOMENTUM_SURGE",
  ENGAGEMENT_SURGE: "ENGAGEMENT_DECLINE",
  ENGAGEMENT_DECLINE: "ENGAGEMENT_SURGE",
};

// ─── Copy templates (§7) — coach-like, specific deltas, never blaming ───────

type AlertContext = Record<string, number | string | null>;

const fmt = (v: unknown): string =>
  typeof v === "number" ? v.toLocaleString("en-US") : String(v ?? "—");

/**
 * Build the stored title + message for a fired alert from its metric
 * snapshot. Interpolation happens at WRITE time so the row is self-contained
 * (the UI renders stored text; `context` stays available for chips).
 */
export function buildAlertCopy(
  type: CreatorTrendAlertType,
  ctx: AlertContext,
): { title: string; message: string } {
  switch (type) {
    case "MOMENTUM_DECLINE":
      return {
        title: "Views dropped week-over-week",
        message: `Views fell ${Math.abs(Number(ctx.deltaPct ?? 0))}% week-over-week (${fmt(ctx.priorViews)} → ${fmt(ctx.recentViews)}). Review their recent posts for low-performing formats or timing.`,
      };
    case "ENGAGEMENT_DECLINE":
      return {
        title: "Engagement rate falling",
        message: `Engagement fell to ${fmt(ctx.currentRatePct)}% from ${fmt(ctx.priorRatePct)}% week-over-week. Their audience may be cooling on the current format — suggest fresh hooks or a format mix-up.`,
      };
    case "CADENCE_COLLAPSE":
      return {
        title: "Posting pace collapsed",
        message: `Posting dropped from ${fmt(ctx.priorPosts)} post${Number(ctx.priorPosts) === 1 ? "" : "s"} to ${fmt(ctx.recentPosts)} week-over-week. A quick check-in now usually beats a re-onboarding later.`,
      };
    case "GOING_DORMANT":
      return {
        title: "Going dormant",
        message:
          ctx.daysSinceLast == null
            ? "No posts on record in the active window. Check in about content plans or blockers."
            : `${fmt(ctx.daysSinceLast)} days since last post. Check in about content plans or blockers.`,
      };
    case "AVG_VIEWS_DECLINE":
      return {
        title: "Average views per post declining",
        message: `Average views per post fell to ${fmt(ctx.currentAvgViews)} from ${fmt(ctx.priorAvgViews)} (${fmt(ctx.deltaPct)}%). Review what changed — format, timing, or topic — and steer back to what worked.`,
      };
    case "MOMENTUM_SURGE":
      return {
        title: "Views surging week-over-week",
        message: `Views jumped ${fmt(ctx.deltaPct)}% week-over-week (${fmt(ctx.priorViews)} → ${fmt(ctx.recentViews)}). This creator's recent content style is resonating — consider boosting similar themes & posting at peak times.`,
      };
    case "BREAKOUT_POST":
      return {
        title: "Breakout post detected",
        message: `A post hit ${fmt(ctx.postViews)} views — ${fmt(ctx.multiplier)}x their usual ${fmt(ctx.priorAvgViews)} average. Promote it and plan a follow-up.`,
      };
    case "ENGAGEMENT_SURGE":
      return {
        title: "Engagement rate surging",
        message: `Engagement climbed to ${fmt(ctx.currentRatePct)}% from ${fmt(ctx.priorRatePct)}% week-over-week. Their audience is hooked — a great moment for community prompts or a series.`,
      };
    case "CONSISTENCY_MILESTONE":
      return {
        title: `${fmt(ctx.streakDays)}-day posting streak`,
        message: `Posted every day for ${fmt(ctx.streakDays)} consecutive days on top of a ${fmt(ctx.baselineWeekly)}/week baseline. Consistency compounds — celebrate it and keep the cadence going.`,
      };
  }
}
