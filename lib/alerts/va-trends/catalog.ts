/**
 * VA trend alerts — thresholds, group/severity maps, inverse pairs, copy.
 * Money-free by construction. v1 thresholds are code constants.
 */
import type {
  VaTrendAlertType,
  TrendAlertGroup,
  TrendAlertSeverity,
} from "./types";

export interface VaTrendThresholds {
  warmupBacklog: {
    minPendingHigh: number;
    minPendingWithCreators: number;
    minAssignedCreators: number;
    cooldownDays: number;
  };
  warmupSlow: {
    minPending: number;
    maxCompleted7d: number;
    cooldownDays: number;
  };
  warmupStrong: {
    minCompleted7d: number;
    cooldownDays: number;
  };
  queueCleared: {
    maxPending: number;
    minTodayDone: number;
    cooldownDays: number;
  };
}

export const DEFAULT_THRESHOLDS: VaTrendThresholds = {
  warmupBacklog: {
    minPendingHigh: 6,
    minPendingWithCreators: 4,
    minAssignedCreators: 1,
    cooldownDays: 7,
  },
  warmupSlow: {
    minPending: 2,
    maxCompleted7d: 3,
    cooldownDays: 7,
  },
  warmupStrong: {
    minCompleted7d: 10,
    cooldownDays: 7,
  },
  queueCleared: {
    maxPending: 0,
    minTodayDone: 2,
    cooldownDays: 7,
  },
};

export const TREND_ALERT_SEVERITY: Record<VaTrendAlertType, TrendAlertSeverity> = {
  VA_WARMUP_BACKLOG: "WARN",
  VA_WARMUP_SLOW: "WARN",
  VA_WARMUP_STRONG: "WIN",
  VA_QUEUE_CLEARED: "WIN",
};

export const TREND_ALERT_GROUP: Record<VaTrendAlertType, TrendAlertGroup> = {
  VA_WARMUP_BACKLOG: "NEEDS_ATTENTION",
  VA_WARMUP_SLOW: "NEEDS_ATTENTION",
  VA_WARMUP_STRONG: "WINS",
  VA_QUEUE_CLEARED: "WINS",
};

export const TREND_ALERT_PERIOD: Record<VaTrendAlertType, string> = {
  VA_WARMUP_BACKLOG: "7d",
  VA_WARMUP_SLOW: "7d",
  VA_WARMUP_STRONG: "7d",
  VA_QUEUE_CLEARED: "7d",
};

export const TREND_ALERT_COOLDOWN_DAYS: Record<VaTrendAlertType, number> = {
  VA_WARMUP_BACKLOG: DEFAULT_THRESHOLDS.warmupBacklog.cooldownDays,
  VA_WARMUP_SLOW: DEFAULT_THRESHOLDS.warmupSlow.cooldownDays,
  VA_WARMUP_STRONG: DEFAULT_THRESHOLDS.warmupStrong.cooldownDays,
  VA_QUEUE_CLEARED: DEFAULT_THRESHOLDS.queueCleared.cooldownDays,
};

export const TREND_ALERT_INVERSE: Partial<
  Record<VaTrendAlertType, VaTrendAlertType>
> = {
  VA_WARMUP_BACKLOG: "VA_QUEUE_CLEARED",
  VA_QUEUE_CLEARED: "VA_WARMUP_BACKLOG",
  VA_WARMUP_SLOW: "VA_WARMUP_STRONG",
  VA_WARMUP_STRONG: "VA_WARMUP_SLOW",
};

type AlertContext = Record<string, number | string | null>;
const fmt = (v: unknown): string =>
  typeof v === "number" ? v.toLocaleString("en-US") : String(v ?? "-");

export function buildAlertCopy(
  type: VaTrendAlertType,
  ctx: AlertContext,
): { title: string; message: string } {
  switch (type) {
    case "VA_WARMUP_BACKLOG":
      return {
        title: "Warmup queue building up",
        message: `${fmt(ctx.warmupTodayPending)} warmup task${Number(ctx.warmupTodayPending) === 1 ? "" : "s"} still open today across ${fmt(ctx.assignedCreators)} assigned creator${Number(ctx.assignedCreators) === 1 ? "" : "s"}. Check capacity or reassign if needed.`,
      };
    case "VA_WARMUP_SLOW":
      return {
        title: "Warmup pace slowing",
        message: `Only ${fmt(ctx.warmupCompleted7d)} warmup${Number(ctx.warmupCompleted7d) === 1 ? "" : "s"} finished in the last 7 days with ${fmt(ctx.warmupTodayPending)} still open today. A quick check-in may unblock progress.`,
      };
    case "VA_WARMUP_STRONG":
      return {
        title: "Strong warmup throughput",
        message: `${fmt(ctx.warmupCompleted7d)} warmups completed in the last 7 days — great momentum.`,
      };
    case "VA_QUEUE_CLEARED":
      return {
        title: "Today's warmup queue cleared",
        message: `No open warmup tasks today with ${fmt(ctx.warmupTodayDone)} completed — solid turnaround.`,
      };
  }
}
