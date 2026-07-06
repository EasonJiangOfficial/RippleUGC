/**
 * Editor trend alerts — shared types.
 *
 * MONEY-FREE: queue depth, throughput counts, assigned students only.
 * Worker code imports from here; Next.js app code must never import worker/.
 */

export const EDITOR_TREND_ALERT_TYPES = [
  "EDITOR_QUEUE_BACKLOG",
  "EDITOR_THROUGHPUT_SLOW",
  "EDITOR_THROUGHPUT_STRONG",
  "EDITOR_QUEUE_CLEARED",
] as const;

export type EditorTrendAlertType = (typeof EDITOR_TREND_ALERT_TYPES)[number];

export type TrendAlertSeverity = "WIN" | "INFO" | "WARN";
export type TrendAlertGroup = "WINS" | "NEEDS_ATTENTION";

/** Per-editor workload snapshot the pure evaluator consumes. */
export interface EditorWorkloadSnapshot {
  editorId: string;
  /** Videos currently in the EDITING phase across assigned students. */
  inEditingNow: number;
  /** DONE edits credited to this editor in the last 7 UTC days. */
  videosEdited7d: number;
  /** Count of assigned creator students. */
  assignedStudents: number;
}

/** A fired alert candidate — pure output of the evaluator, pre-persistence. */
export interface CandidateEditorAlert {
  editorId: string;
  alertType: EditorTrendAlertType;
  severity: TrendAlertSeverity;
  period: string;
  title: string;
  message: string;
  context: Record<string, number | string | null>;
  cooldownDays: number;
}

/** Serialized alert row for API responses (ISO timestamp strings). */
export interface EditorTrendAlertDTO {
  id: string;
  editorId: string;
  editorName: string | null;
  editorImage: string | null;
  alertType: EditorTrendAlertType;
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

export interface EditorTrendAlertListResponse {
  alerts: EditorTrendAlertDTO[];
  unreadCount: number;
  total: number;
  page: number;
  limit: number;
}
