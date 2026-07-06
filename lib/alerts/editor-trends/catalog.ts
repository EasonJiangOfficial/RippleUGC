/**
 * Editor trend alerts — thresholds, group/severity maps, inverse pairs, copy.
 * Money-free by construction. v1 thresholds are code constants.
 */
import type {
  EditorTrendAlertType,
  TrendAlertGroup,
  TrendAlertSeverity,
} from "./types";

export interface EditorTrendThresholds {
  queueBacklog: {
    minInEditingHigh: number;
    minInEditingWithStudents: number;
    minAssignedStudents: number;
    cooldownDays: number;
  };
  throughputSlow: {
    minInEditing: number;
    maxVideosEdited7d: number;
    cooldownDays: number;
  };
  throughputStrong: {
    minVideosEdited7d: number;
    cooldownDays: number;
  };
  queueCleared: {
    maxInEditing: number;
    minVideosEdited7d: number;
    cooldownDays: number;
  };
}

export const DEFAULT_THRESHOLDS: EditorTrendThresholds = {
  queueBacklog: {
    minInEditingHigh: 5,
    minInEditingWithStudents: 3,
    minAssignedStudents: 1,
    cooldownDays: 7,
  },
  throughputSlow: {
    minInEditing: 2,
    maxVideosEdited7d: 1,
    cooldownDays: 7,
  },
  throughputStrong: {
    minVideosEdited7d: 5,
    cooldownDays: 7,
  },
  queueCleared: {
    maxInEditing: 0,
    minVideosEdited7d: 2,
    cooldownDays: 7,
  },
};

export const TREND_ALERT_SEVERITY: Record<EditorTrendAlertType, TrendAlertSeverity> = {
  EDITOR_QUEUE_BACKLOG: "WARN",
  EDITOR_THROUGHPUT_SLOW: "WARN",
  EDITOR_THROUGHPUT_STRONG: "WIN",
  EDITOR_QUEUE_CLEARED: "WIN",
};

export const TREND_ALERT_GROUP: Record<EditorTrendAlertType, TrendAlertGroup> = {
  EDITOR_QUEUE_BACKLOG: "NEEDS_ATTENTION",
  EDITOR_THROUGHPUT_SLOW: "NEEDS_ATTENTION",
  EDITOR_THROUGHPUT_STRONG: "WINS",
  EDITOR_QUEUE_CLEARED: "WINS",
};

export const TREND_ALERT_PERIOD: Record<EditorTrendAlertType, string> = {
  EDITOR_QUEUE_BACKLOG: "7d",
  EDITOR_THROUGHPUT_SLOW: "7d",
  EDITOR_THROUGHPUT_STRONG: "7d",
  EDITOR_QUEUE_CLEARED: "7d",
};

export const TREND_ALERT_COOLDOWN_DAYS: Record<EditorTrendAlertType, number> = {
  EDITOR_QUEUE_BACKLOG: DEFAULT_THRESHOLDS.queueBacklog.cooldownDays,
  EDITOR_THROUGHPUT_SLOW: DEFAULT_THRESHOLDS.throughputSlow.cooldownDays,
  EDITOR_THROUGHPUT_STRONG: DEFAULT_THRESHOLDS.throughputStrong.cooldownDays,
  EDITOR_QUEUE_CLEARED: DEFAULT_THRESHOLDS.queueCleared.cooldownDays,
};

export const TREND_ALERT_INVERSE: Partial<
  Record<EditorTrendAlertType, EditorTrendAlertType>
> = {
  EDITOR_QUEUE_BACKLOG: "EDITOR_QUEUE_CLEARED",
  EDITOR_QUEUE_CLEARED: "EDITOR_QUEUE_BACKLOG",
  EDITOR_THROUGHPUT_SLOW: "EDITOR_THROUGHPUT_STRONG",
  EDITOR_THROUGHPUT_STRONG: "EDITOR_THROUGHPUT_SLOW",
};

type AlertContext = Record<string, number | string | null>;

const fmt = (v: unknown): string =>
  typeof v === "number" ? v.toLocaleString("en-US") : String(v ?? "-");

export function buildAlertCopy(
  type: EditorTrendAlertType,
  ctx: AlertContext,
): { title: string; message: string } {
  switch (type) {
    case "EDITOR_QUEUE_BACKLOG":
      return {
        title: "Edit queue building up",
        message: `${fmt(ctx.inEditingNow)} video${Number(ctx.inEditingNow) === 1 ? "" : "s"} waiting to edit across ${fmt(ctx.assignedStudents)} assigned student${Number(ctx.assignedStudents) === 1 ? "" : "s"}. Check capacity or reassign if needed.`,
      };
    case "EDITOR_THROUGHPUT_SLOW":
      return {
        title: "Editing pace slowing",
        message: `Only ${fmt(ctx.videosEdited7d)} video${Number(ctx.videosEdited7d) === 1 ? "" : "s"} finished in the last 7 days with ${fmt(ctx.inEditingNow)} still in the queue. A quick check-in may unblock progress.`,
      };
    case "EDITOR_THROUGHPUT_STRONG":
      return {
        title: "Strong editing throughput",
        message: `${fmt(ctx.videosEdited7d)} videos edited in the last 7 days — great momentum. Keep the cadence going.`,
      };
    case "EDITOR_QUEUE_CLEARED":
      return {
        title: "Edit queue cleared",
        message: `Queue is empty with ${fmt(ctx.videosEdited7d)} videos finished in the last 7 days. Solid turnaround.`,
      };
  }
}
