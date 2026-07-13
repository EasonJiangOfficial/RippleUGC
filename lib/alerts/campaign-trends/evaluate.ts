/**
 * Campaign pace alerts — pure threshold evaluation (no DB, money-free).
 *
 * Single rule (v1): UNDER_DELIVERY fires when a campaign's published-post
 * count over the trailing window falls below `dailyVideos * windowDays *
 * paceRatio` — i.e. less than half the expected pace by default. Guards:
 *   - dailyVideos <= 0 (the documented "paused" convention) never fires.
 *   - archivedAt !== null never fires.
 *   - a campaign younger than the window can't yet be "behind" (age gate).
 */
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";
import {
  DEFAULT_THRESHOLDS,
  TREND_ALERT_COOLDOWN_DAYS,
  TREND_ALERT_PERIOD,
  TREND_ALERT_SEVERITY,
  buildAlertCopy,
  type CampaignTrendThresholds,
} from "./catalog";
import type {
  CampaignDeliverySnapshot,
  CandidateCampaignAlert,
  CampaignTrendAlertType,
} from "./types";

function candidate(
  type: CampaignTrendAlertType,
  campaignId: string,
  context: Record<string, number | string | null>,
): CandidateCampaignAlert {
  const { title, message } = buildAlertCopy(type, context);
  return {
    campaignId,
    alertType: type,
    severity: TREND_ALERT_SEVERITY[type],
    period: TREND_ALERT_PERIOD[type],
    title,
    message,
    context,
    cooldownDays: TREND_ALERT_COOLDOWN_DAYS[type],
  };
}

/**
 * Evaluate one campaign's delivery pace against the v1 catalog. Returns every
 * alert that fires (today: at most one — UNDER_DELIVERY).
 */
export function evaluateCampaignTrends(
  snapshot: CampaignDeliverySnapshot,
  now: Date = new Date(),
  thresholds: CampaignTrendThresholds = DEFAULT_THRESHOLDS,
): CandidateCampaignAlert[] {
  const t = thresholds.underDelivery;
  const { campaignId, campaignName, dailyVideos, publishedCount, createdAt, archivedAt } =
    snapshot;

  if (archivedAt !== null) return [];
  if (dailyVideos <= 0) return [];

  // Age gate: the campaign must have existed for the FULL window — a
  // campaign created partway through the window hasn't had the chance to
  // deliver its full quota yet, so it can't be flagged "behind pace".
  const windowStart = utcDaysAgo(t.windowDays - 1, now);
  if (createdAt > windowStart) return [];

  const expectedCount = dailyVideos * t.windowDays;
  const thresholdCount = expectedCount * t.paceRatio;
  if (publishedCount >= thresholdCount) return [];

  return [
    candidate("UNDER_DELIVERY", campaignId, {
      campaignName,
      publishedCount,
      expectedCount,
      dailyVideos,
    }),
  ];
}
