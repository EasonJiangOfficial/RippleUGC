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
  BUDGET_CAP_80: "INFO",
  BUDGET_CAP_100: "WARN",
};

export const TREND_ALERT_GROUP: Record<CampaignTrendAlertType, TrendAlertGroup> = {
  UNDER_DELIVERY: "NEEDS_ATTENTION",
  BUDGET_CAP_80: "NEEDS_ATTENTION",
  BUDGET_CAP_100: "NEEDS_ATTENTION",
};

// UNDER_DELIVERY uses a fixed catalog period ("7d" — a rolling window, so the
// same key is reused evaluation after evaluation and cooldownDays alone gates
// re-firing). BUDGET_CAP_80/100 instead key `period` on the CURRENT PAY-CYCLE
// (set per-call by lib/alerts/budget-cap/evaluate.ts, not looked up here) so
// each new cycle gets its own dedupe row regardless of cooldownDays. These
// entries exist only so the Record<CampaignTrendAlertType, string> type is
// total; the value is never read for these two types.
export const TREND_ALERT_PERIOD: Record<CampaignTrendAlertType, string> = {
  UNDER_DELIVERY: "7d",
  BUDGET_CAP_80: "cycle",
  BUDGET_CAP_100: "cycle",
};

// cooldownDays only needs to outlast how long a SINGLE cycle can stay open
// (longest cadence: CUSTOM/MONTHLY) so a repeated evaluation mid-cycle never
// refires the same (campaignId, alertType, period) row — the period key
// changing on the NEXT cycle is what makes it fire again, not this cooldown.
const BUDGET_CAP_COOLDOWN_DAYS = 90;

export const TREND_ALERT_COOLDOWN_DAYS: Record<CampaignTrendAlertType, number> = {
  UNDER_DELIVERY: DEFAULT_THRESHOLDS.underDelivery.cooldownDays,
  BUDGET_CAP_80: BUDGET_CAP_COOLDOWN_DAYS,
  BUDGET_CAP_100: BUDGET_CAP_COOLDOWN_DAYS,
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
        /**
         * ⚠️ NO "Campaign" PREFIX. It used to read `Campaign ${name} delivered
         * …` and that was wrong twice over.
         *
         * WRONG AS A FACT: a Campaign row whose owning brand is a COMMUNITY is
         * a community programme, not a campaign — the distinction is
         * first-class in `isCommunityCampaign` (lib/campaign-categories.ts).
         * The owner caught this on "User Generated Motion UGC Program", which
         * is one of 18 rows of that name, every one of them
         * `brand.orgType === COMMUNITY`. Calling it a campaign in an alert
         * told the community owner their community was something it is not.
         *
         * WRONG AS COPY: the alert card already renders the name immediately
         * above this title, so the prefix repeated it — and none of the three
         * sibling alerts below carry a noun either (`${name} has spent …`).
         * This one was the outlier.
         *
         * Naming the entity type here would mean branching on org type for a
         * word the reader does not need. Dropping it is correct for BOTH
         * kinds, which is why this is a deletion and not a conditional.
         */
        title: `${fmt(ctx.campaignName)} delivered ${fmt(ctx.publishedCount)} of ${fmt(ctx.expectedCount)} expected videos this week`,
        message: `${fmt(ctx.publishedCount)} of ${fmt(ctx.expectedCount)} expected videos posted in the last 7 days against a ${fmt(ctx.dailyVideos)}/day target. Check in with the creator or adjust the daily target if needed.`,
      };
    case "BUDGET_CAP_80":
      return {
        title: `${fmt(ctx.campaignName)} has spent ${fmt(ctx.pct)}% of its budget cap`,
        message: `This cycle's projected spend is $${fmt(ctx.cycleSpend)} of the $${fmt(ctx.budgetCap)} budget cap. Planning number only — it never blocks posting or payouts.`,
      };
    case "BUDGET_CAP_100":
      return {
        title: `${fmt(ctx.campaignName)} has reached its budget cap`,
        message: `This cycle's projected spend is $${fmt(ctx.cycleSpend)}, at or above the $${fmt(ctx.budgetCap)} budget cap. Planning number only — posting and payouts continue unaffected.`,
      };
  }
}
