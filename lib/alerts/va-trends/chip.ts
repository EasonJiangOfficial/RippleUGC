/**
 * Metric chip text for VA trend alert cards.
 */
import type { VaTrendAlertDTO } from "./types";

export type ChipAlert = Pick<VaTrendAlertDTO, "alertType" | "context">;

export function alertChipText(alert: ChipAlert): string {
  const ctx = alert.context ?? {};
  switch (alert.alertType) {
    case "VA_WARMUP_BACKLOG":
      return `${ctx.warmupTodayPending ?? 0} open today`;
    case "VA_WARMUP_SLOW":
    case "VA_WARMUP_STRONG":
      return `${ctx.warmupCompleted7d ?? 0} / 7d`;
    case "VA_QUEUE_CLEARED":
      return `${ctx.warmupTodayDone ?? 0} done today`;
  }
}
