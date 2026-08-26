/**
 * VA trend alerts — shared types.
 *
 * MONEY-FREE: warmup task counts, today's queue, assigned creators only.
 */
export const VA_TREND_ALERT_TYPES = [
  "VA_WARMUP_BACKLOG",
  "VA_WARMUP_SLOW",
  "VA_WARMUP_STRONG",
  "VA_QUEUE_CLEARED",
] as const;

export type VaTrendAlertType = (typeof VA_TREND_ALERT_TYPES)[number];

export type TrendAlertSeverity = "WIN" | "INFO" | "WARN";
export type TrendAlertGroup = "WINS" | "NEEDS_ATTENTION";

/** Per-VA workload snapshot the pure evaluator consumes. */
export interface VaWorkloadSnapshot {
  vaId: string;
  /** Warmup tasks assigned today (all statuses). */
  warmupTodayTotal: number;
  /** Warmup tasks completed today (DONE / QA_PASSED). */
  warmupTodayDone: number;
  /** PENDING + CLAIMED tasks still open today. */
  warmupTodayPending: number;
  /** Completed warmup tasks in the last 7 UTC days. */
  warmupCompleted7d: number;
  assignedCreators: number;
}

export interface CandidateVaAlert {
  vaId: string;
  alertType: VaTrendAlertType;
  severity: TrendAlertSeverity;
  period: string;
  title: string;
  message: string;
  context: Record<string, number | string | null>;
  cooldownDays: number;
}

export interface VaTrendAlertDTO {
  id: string;
  vaId: string;
  vaName: string | null;
  vaImage: string | null;
  alertType: VaTrendAlertType;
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

export interface VaTrendAlertListResponse {
  alerts: VaTrendAlertDTO[];
  unreadCount: number;
  total: number;
  page: number;
  limit: number;
}
