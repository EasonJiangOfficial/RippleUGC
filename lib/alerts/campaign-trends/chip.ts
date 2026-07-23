/**
 * Metric-delta chip text for campaign pace alerts.
 */
import type { CampaignTrendAlertDTO } from "./types";

export type ChipAlert = Pick<CampaignTrendAlertDTO, "alertType" | "context">;

export function alertChipText(alert: ChipAlert): string | null {
  const ctx = alert.context ?? {};
  const num = (k: string): number | null =>
    typeof ctx[k] === "number" ? (ctx[k] as number) : null;

  switch (alert.alertType) {
    case "UNDER_DELIVERY": {
      const published = num("publishedCount");
      const expected = num("expectedCount");
      if (published === null || expected === null) return null;
      return `${published}/${expected} this week`;
    }
    case "BUDGET_CAP_80":
    case "BUDGET_CAP_100": {
      const pct = num("pct");
      return pct === null ? null : `${pct}% of cap`;
    }
  }
}
