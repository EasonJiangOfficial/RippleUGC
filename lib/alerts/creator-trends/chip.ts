/**
 * Metric-delta chip text for a creator trend alert.
 *
 * Extracted from AlertCard so BOTH the alert UI and the server-side Discord
 * "Ping" (lib/alerts/discord-ping.ts) render the exact same metric string from
 * the stored `context` snapshot. MONEY-FREE by construction — `context` only
 * ever holds view/engagement/cadence numbers, never pay.
 */
import type { CreatorTrendAlertDTO } from "./types";

/** The subset of an alert the chip derives from (alertType + context snapshot). */
export type ChipAlert = Pick<CreatorTrendAlertDTO, "alertType" | "context">;

/** Metric-delta chip text per type, from the context snapshot (null = none). */
export function alertChipText(alert: ChipAlert): string | null {
  const ctx = alert.context ?? {};
  const num = (k: string): number | null =>
    typeof ctx[k] === "number" ? (ctx[k] as number) : null;
  const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

  switch (alert.alertType) {
    case "MOMENTUM_SURGE":
    case "MOMENTUM_DECLINE": {
      const d = num("deltaPct");
      return d === null ? null : `${signed(d)}% views`;
    }
    case "AVG_VIEWS_DECLINE": {
      const d = num("deltaPct");
      return d === null ? null : `${signed(d)}% avg views`;
    }
    case "ENGAGEMENT_SURGE":
    case "ENGAGEMENT_DECLINE": {
      const d = num("deltaPct");
      return d === null ? null : `${signed(d)}% engagement`;
    }
    case "CADENCE_COLLAPSE": {
      const prior = num("priorPosts");
      const recent = num("recentPosts");
      return prior === null || recent === null
        ? null
        : `${prior} → ${recent} posts/wk`;
    }
    case "GOING_DORMANT": {
      const d = num("daysSinceLast");
      return d === null ? null : `${d}d quiet`;
    }
    case "BREAKOUT_POST": {
      const m = num("multiplier");
      return m === null ? null : `${m}x avg`;
    }
    case "VIRAL_VELOCITY": {
      const vph = num("viewsPerHour");
      return vph === null ? null : `${vph.toLocaleString("en-US")}/hr`;
    }
    case "CONSISTENCY_MILESTONE": {
      const s = num("streakDays");
      return s === null ? null : `${s}-day streak`;
    }
  }
}
