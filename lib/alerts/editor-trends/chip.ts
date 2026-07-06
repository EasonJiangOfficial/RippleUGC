/**
 * Metric-delta chip text for editor trend alerts.
 */
import type { EditorTrendAlertDTO } from "./types";

export type ChipAlert = Pick<EditorTrendAlertDTO, "alertType" | "context">;

export function alertChipText(alert: ChipAlert): string | null {
  const ctx = alert.context ?? {};
  const num = (k: string): number | null =>
    typeof ctx[k] === "number" ? (ctx[k] as number) : null;

  switch (alert.alertType) {
    case "EDITOR_QUEUE_BACKLOG": {
      const n = num("inEditingNow");
      return n === null ? null : `${n} in queue`;
    }
    case "EDITOR_THROUGHPUT_SLOW":
    case "EDITOR_THROUGHPUT_STRONG":
    case "EDITOR_QUEUE_CLEARED": {
      const n = num("videosEdited7d");
      return n === null ? null : `${n} edited/7d`;
    }
  }
}
