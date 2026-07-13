/**
 * Campaign pace alerts — thresholds, group/severity maps, copy.
 * Money-free by construction. v1 thresholds are code constants.
 */
import type {
  CampaignTrendAlertType,
  TrendAlertGroup,
  TrendAlertSeverity,
} from "./types";

export interface CampaignTrendThresholds {
  underDelivery: {
    /** Trailing window, in days, the publish pace is measured over. */
    windowDays: number;
    /** Fires when publishedCount < dailyVideos * windowDays * paceRatio. */
    paceRatio: number;
    cooldownDays: number;
  };
}

export const DEFAULT_THRESHOLDS: CampaignTrendThresholds = {
  underDelivery: {
    windowDays: 7,
    paceRatio: 0.5,
    cooldownDays: 7,
  },
};

export const TREND_ALERT_SEVERITY: Record<CampaignTrendAlertType, TrendAlertSeverity> = {
  UNDER_DELIVERY: "WARN",
};

export const TREND_ALERT_GROUP: Record<CampaignTrendAlertType, TrendAlertGroup> = {
  UNDER_DELIVERY: "NEEDS_ATTENTION",
};

export const TREND_ALERT_PERIOD: Record<CampaignTrendAlertType, string> = {
  UNDER_DELIVERY: "7d",
};

export const TREND_ALERT_COOLDOWN_DAYS: Record<CampaignTrendAlertType, number> = {
  UNDER_DELIVERY: DEFAULT_THRESHOLDS.underDelivery.cooldownDays,
};

// No inverse ("back on pace") alert type exists in v1 — under-delivery is the
// only rule. Kept for structural parity with creator/editor/va-trends'
// persist.ts, which reads this map generically (an empty map is a no-op).
export const TREND_ALERT_INVERSE: Partial<
  Record<CampaignTrendAlertType, CampaignTrendAlertType>
> = {};

type AlertContext = Record<string, number | string | null>;

const fmt = (v: unknown): string =>
  typeof v === "number" ? v.toLocaleString("en-US") : String(v ?? "-");

export function buildAlertCopy(
  type: CampaignTrendAlertType,
  ctx: AlertContext,
): { title: string; message: string } {
  switch (type) {
    case "UNDER_DELIVERY":
      return {
        title: `Campaign ${fmt(ctx.campaignName)} delivered ${fmt(ctx.publishedCount)} of ${fmt(ctx.expectedCount)} expected videos this week`,
        message: `${fmt(ctx.publishedCount)} of ${fmt(ctx.expectedCount)} expected videos posted in the last 7 days against a ${fmt(ctx.dailyVideos)}/day target. Check in with the creator or adjust the daily target if needed.`,
      };
  }
}
