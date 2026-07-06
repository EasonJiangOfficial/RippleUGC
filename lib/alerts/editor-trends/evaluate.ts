/**
 * Editor trend alerts — pure threshold evaluation (no DB, money-free).
 */
import {
  DEFAULT_THRESHOLDS,
  TREND_ALERT_COOLDOWN_DAYS,
  TREND_ALERT_PERIOD,
  TREND_ALERT_SEVERITY,
  buildAlertCopy,
  type EditorTrendThresholds,
} from "./catalog";
import type {
  CandidateEditorAlert,
  EditorTrendAlertType,
  EditorWorkloadSnapshot,
} from "./types";

function candidate(
  type: EditorTrendAlertType,
  editorId: string,
  context: Record<string, number | string | null>,
): CandidateEditorAlert {
  const { title, message } = buildAlertCopy(type, context);
  return {
    editorId,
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
 * Evaluate editor workload against the v1 catalog. Returns every alert that fires.
 */
export function evaluateEditorTrends(
  snapshot: EditorWorkloadSnapshot,
  thresholds: EditorTrendThresholds = DEFAULT_THRESHOLDS,
): CandidateEditorAlert[] {
  const out: CandidateEditorAlert[] = [];
  const t = thresholds;
  const { editorId, inEditingNow, videosEdited7d, assignedStudents } = snapshot;

  // EDITOR_QUEUE_BACKLOG: inEditingNow >= 5 OR (inEditingNow >= 3 && assignedStudents >= 1)
  if (
    inEditingNow >= t.queueBacklog.minInEditingHigh ||
    (inEditingNow >= t.queueBacklog.minInEditingWithStudents &&
      assignedStudents >= t.queueBacklog.minAssignedStudents)
  ) {
    out.push(
      candidate("EDITOR_QUEUE_BACKLOG", editorId, {
        inEditingNow,
        assignedStudents,
      }),
    );
  }

  // EDITOR_THROUGHPUT_SLOW: inEditingNow >= 2 && videosEdited7d <= 1
  if (
    inEditingNow >= t.throughputSlow.minInEditing &&
    videosEdited7d <= t.throughputSlow.maxVideosEdited7d
  ) {
    out.push(
      candidate("EDITOR_THROUGHPUT_SLOW", editorId, {
        inEditingNow,
        videosEdited7d,
      }),
    );
  }

  // EDITOR_THROUGHPUT_STRONG: videosEdited7d >= 5
  if (videosEdited7d >= t.throughputStrong.minVideosEdited7d) {
    out.push(
      candidate("EDITOR_THROUGHPUT_STRONG", editorId, {
        videosEdited7d,
      }),
    );
  }

  // EDITOR_QUEUE_CLEARED: inEditingNow === 0 && videosEdited7d >= 2
  if (
    inEditingNow <= t.queueCleared.maxInEditing &&
    videosEdited7d >= t.queueCleared.minVideosEdited7d
  ) {
    out.push(
      candidate("EDITOR_QUEUE_CLEARED", editorId, {
        inEditingNow,
        videosEdited7d,
      }),
    );
  }

  return out;
}
