/**
 * Campaign pace / under-delivery + budget-cap spend alerts — shared types.
 *
 * UNDER_DELIVERY is MONEY-FREE (dailyVideos target + published-post counts
 * only) and is fired by worker/campaign-pace-alerts.ts. BUDGET_CAP_80 /
 * BUDGET_CAP_100 (lib/alerts/budget-cap/) read a campaign's own earnings
 * aggregation (lib/campaign-earnings.ts) — never the payout engine — and are
 * fired app-side. Both share this table + dedupe mechanism.
 * This module lives in lib/, not worker/, so both sides may import it; the
 * project rule is app code must never import FROM worker/.
 */

export const CAMPAIGN_TREND_ALERT_TYPES = [
  "UNDER_DELIVERY",
  // Budget cap spend alerts (lib/alerts/budget-cap/evaluate.ts) reuse this
  // same CampaignTrendAlert table + dedupe mechanism (composite-unique
  // upsert + cooldownUntil) — see that module for the evaluator. `period` on
  // these two types is the current pay-cycle key (not a fixed catalog
  // value), so a new cycle always gets a fresh dedupe row.
  "BUDGET_CAP_80",
  "BUDGET_CAP_100",
] as const;

export type CampaignTrendAlertType = (typeof CAMPAIGN_TREND_ALERT_TYPES)[number];

export type TrendAlertSeverity = "WIN" | "INFO" | "WARN";
export type TrendAlertGroup = "WINS" | "NEEDS_ATTENTION";

/**
 * Per-campaign delivery snapshot the pure evaluator consumes. `publishedCount`
 * is the number of distinct ScheduledPost rows on this campaign that reached
 * PUBLISHED/PARTIALLY_PUBLISHED with at least one target actually published
 * within the trailing window (the worker computes this via PostTarget.publishedAt,
 * mirroring lib/pay-cycle-service.ts's ground-truth publish-window convention).
 */
export interface CampaignDeliverySnapshot {
  campaignId: string;
  campaignName: string;
  /** Campaign.dailyVideos — the post-planner daily target. 0 = paused (never fires). */
  dailyVideos: number;
  /** Published/partially-published post count in the trailing window. */
  publishedCount: number;
  createdAt: Date;
  /** Soft-archive timestamp — non-null campaigns never fire. */
  archivedAt: Date | null;
}

/** A fired alert candidate — pure output of the evaluator, pre-persistence. */
export interface CandidateCampaignAlert {
  campaignId: string;
  alertType: CampaignTrendAlertType;
  severity: TrendAlertSeverity;
  period: string;
  title: string;
  message: string;
  context: Record<string, number | string | null>;
  cooldownDays: number;
}

/** Serialized alert row for API responses (ISO timestamp strings). */
export interface CampaignTrendAlertDTO {
  id: string;
  campaignId: string;
  campaignName: string | null;
  campaignImage: string | null;
  /** The creator who owns this campaign row — used for the "View Creator"
   * deep link (org dashboards have no dedicated per-campaign detail page). */
  creatorId: string;
  alertType: CampaignTrendAlertType;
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

export interface CampaignTrendAlertListResponse {
  alerts: CampaignTrendAlertDTO[];
  unreadCount: number;
  total: number;
  page: number;
  limit: number;
}
