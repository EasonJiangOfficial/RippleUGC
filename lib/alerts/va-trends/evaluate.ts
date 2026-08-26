/**
 * VA trend alerts — pure threshold evaluation (no DB, money-free).
 */
import {
  DEFAULT_THRESHOLDS,
  TREND_ALERT_COOLDOWN_DAYS,
  TREND_ALERT_PERIOD,
  TREND_ALERT_SEVERITY,
  buildAlertCopy,
  type VaTrendThresholds,
} from "./catalog";
import type {
  CandidateVaAlert,
  VaTrendAlertType,
  VaWorkloadSnapshot,
} from "./types";

function candidate(
  type: VaTrendAlertType,
  vaId: string,
  context: Record<string, number | string | null>,
): CandidateVaAlert {
  const { title, message } = buildAlertCopy(type, context);
  return {
    vaId,
    alertType: type,
    severity: TREND_ALERT_SEVERITY[type],
    period: TREND_ALERT_PERIOD[type],
    title,
    message,
    context,
    cooldownDays: TREND_ALERT_COOLDOWN_DAYS[type],
  };
}

export function evaluateVaTrends(
  snapshot: VaWorkloadSnapshot,
  thresholds: VaTrendThresholds = DEFAULT_THRESHOLDS,
): CandidateVaAlert[] {
  const out: CandidateVaAlert[] = [];
  const t = thresholds;
  const {
    vaId,
    warmupTodayPending,
    warmupTodayDone,
    warmupCompleted7d,
    assignedCreators,
  } = snapshot;

  if (
    warmupTodayPending >= t.warmupBacklog.minPendingHigh ||
    (warmupTodayPending >= t.warmupBacklog.minPendingWithCreators &&
      assignedCreators >= t.warmupBacklog.minAssignedCreators)
  ) {
    out.push(
      candidate("VA_WARMUP_BACKLOG", vaId, {
        warmupTodayPending,
        assignedCreators,
      }),
    );
  }

  if (
    warmupTodayPending >= t.warmupSlow.minPending &&
    warmupCompleted7d <= t.warmupSlow.maxCompleted7d
  ) {
    out.push(
      candidate("VA_WARMUP_SLOW", vaId, {
        warmupTodayPending,
        warmupCompleted7d,
      }),
    );
  }

  if (warmupCompleted7d >= t.warmupStrong.minCompleted7d) {
    out.push(
      candidate("VA_WARMUP_STRONG", vaId, {
        warmupCompleted7d,
      }),
    );
  }

  if (
    warmupTodayPending <= t.queueCleared.maxPending &&
    warmupTodayDone >= t.queueCleared.minTodayDone
  ) {
    out.push(
      candidate("VA_QUEUE_CLEARED", vaId, {
        warmupTodayPending,
        warmupTodayDone,
      }),
    );
  }

  return out;
}
