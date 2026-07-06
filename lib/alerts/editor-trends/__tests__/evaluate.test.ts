/**
 * Unit tests for the pure editor-trend evaluator.
 */
import { describe, it, expect } from "vitest";
import { evaluateEditorTrends } from "@/lib/alerts/editor-trends/evaluate";
import {
  DEFAULT_THRESHOLDS,
  TREND_ALERT_GROUP,
  TREND_ALERT_SEVERITY,
} from "@/lib/alerts/editor-trends/catalog";
import type {
  EditorTrendAlertType,
  EditorWorkloadSnapshot,
} from "@/lib/alerts/editor-trends/types";

function snap(over: Partial<EditorWorkloadSnapshot>): EditorWorkloadSnapshot {
  return {
    editorId: "editor-1",
    inEditingNow: 0,
    videosEdited7d: 0,
    assignedStudents: 0,
    ...over,
  };
}

function fired(over: Partial<EditorWorkloadSnapshot>): EditorTrendAlertType[] {
  return evaluateEditorTrends(snap(over)).map((c) => c.alertType);
}

describe("evaluateEditorTrends", () => {
  it("fires EDITOR_QUEUE_BACKLOG when inEditingNow >= 5", () => {
    expect(fired({ inEditingNow: 5 })).toContain("EDITOR_QUEUE_BACKLOG");
    expect(fired({ inEditingNow: 2, assignedStudents: 0, videosEdited7d: 3 })).not.toContain(
      "EDITOR_QUEUE_BACKLOG",
    );
  });

  it("fires EDITOR_QUEUE_BACKLOG when inEditingNow >= 3 with assigned students", () => {
    expect(fired({ inEditingNow: 3, assignedStudents: 1 })).toContain(
      "EDITOR_QUEUE_BACKLOG",
    );
    expect(fired({ inEditingNow: 3, assignedStudents: 0 })).not.toContain(
      "EDITOR_QUEUE_BACKLOG",
    );
  });

  it("fires EDITOR_THROUGHPUT_SLOW when queue >= 2 and videosEdited7d <= 1", () => {
    expect(fired({ inEditingNow: 2, videosEdited7d: 1 })).toContain(
      "EDITOR_THROUGHPUT_SLOW",
    );
    expect(fired({ inEditingNow: 2, videosEdited7d: 2 })).not.toContain(
      "EDITOR_THROUGHPUT_SLOW",
    );
    expect(fired({ inEditingNow: 1, videosEdited7d: 0 })).not.toContain(
      "EDITOR_THROUGHPUT_SLOW",
    );
  });

  it("fires EDITOR_THROUGHPUT_STRONG when videosEdited7d >= 5", () => {
    expect(fired({ videosEdited7d: 5 })).toContain("EDITOR_THROUGHPUT_STRONG");
    expect(fired({ videosEdited7d: 4 })).not.toContain(
      "EDITOR_THROUGHPUT_STRONG",
    );
  });

  it("fires EDITOR_QUEUE_CLEARED when queue empty and videosEdited7d >= 2", () => {
    expect(fired({ inEditingNow: 0, videosEdited7d: 2 })).toContain(
      "EDITOR_QUEUE_CLEARED",
    );
    expect(fired({ inEditingNow: 1, videosEdited7d: 2 })).not.toContain(
      "EDITOR_QUEUE_CLEARED",
    );
    expect(fired({ inEditingNow: 0, videosEdited7d: 1 })).not.toContain(
      "EDITOR_QUEUE_CLEARED",
    );
  });

  it("maps severity and group from catalog", () => {
    const candidates = evaluateEditorTrends(
      snap({ inEditingNow: 5, videosEdited7d: 5 }),
    );
    for (const c of candidates) {
      expect(c.severity).toBe(TREND_ALERT_SEVERITY[c.alertType]);
      expect(TREND_ALERT_GROUP[c.alertType]).toBeDefined();
      expect(c.period).toBe("7d");
      expect(c.cooldownDays).toBe(DEFAULT_THRESHOLDS.queueBacklog.cooldownDays);
    }
  });
});
