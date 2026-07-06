/**
 * Unit tests for the pure VA-trend evaluator.
 */
import { describe, it, expect } from "vitest";
import { evaluateVaTrends } from "@/lib/alerts/va-trends/evaluate";
import {
  DEFAULT_THRESHOLDS,
  TREND_ALERT_GROUP,
  TREND_ALERT_SEVERITY,
} from "@/lib/alerts/va-trends/catalog";
import type {
  VaTrendAlertType,
  VaWorkloadSnapshot,
} from "@/lib/alerts/va-trends/types";

function snap(over: Partial<VaWorkloadSnapshot>): VaWorkloadSnapshot {
  return {
    vaId: "va-1",
    warmupTodayTotal: 0,
    warmupTodayDone: 0,
    warmupTodayPending: 0,
    warmupCompleted7d: 0,
    assignedCreators: 0,
    ...over,
  };
}

function fired(over: Partial<VaWorkloadSnapshot>): VaTrendAlertType[] {
  return evaluateVaTrends(snap(over)).map((c) => c.alertType);
}

describe("evaluateVaTrends", () => {
  it("fires VA_WARMUP_BACKLOG when pending >= 6", () => {
    expect(fired({ warmupTodayPending: 6 })).toContain("VA_WARMUP_BACKLOG");
    expect(fired({ warmupTodayPending: 5 })).not.toContain("VA_WARMUP_BACKLOG");
  });

  it("fires VA_WARMUP_BACKLOG when pending >= 4 with assigned creators", () => {
    expect(fired({ warmupTodayPending: 4, assignedCreators: 1 })).toContain(
      "VA_WARMUP_BACKLOG",
    );
    expect(fired({ warmupTodayPending: 4, assignedCreators: 0 })).not.toContain(
      "VA_WARMUP_BACKLOG",
    );
  });

  it("fires VA_WARMUP_SLOW when pending >= 2 and completed7d <= 3", () => {
    expect(fired({ warmupTodayPending: 2, warmupCompleted7d: 3 })).toContain(
      "VA_WARMUP_SLOW",
    );
    expect(fired({ warmupTodayPending: 2, warmupCompleted7d: 4 })).not.toContain(
      "VA_WARMUP_SLOW",
    );
  });

  it("fires VA_WARMUP_STRONG when completed7d >= 10", () => {
    expect(fired({ warmupCompleted7d: 10 })).toContain("VA_WARMUP_STRONG");
    expect(fired({ warmupCompleted7d: 9 })).not.toContain("VA_WARMUP_STRONG");
  });

  it("fires VA_QUEUE_CLEARED when pending empty and today done >= 2", () => {
    expect(
      fired({ warmupTodayPending: 0, warmupTodayDone: 2 }),
    ).toContain("VA_QUEUE_CLEARED");
    expect(
      fired({ warmupTodayPending: 1, warmupTodayDone: 2 }),
    ).not.toContain("VA_QUEUE_CLEARED");
  });

  it("maps severity and group from catalog", () => {
    const candidates = evaluateVaTrends(
      snap({ warmupTodayPending: 6, warmupCompleted7d: 10, warmupTodayDone: 2 }),
    );
    for (const c of candidates) {
      expect(c.severity).toBe(TREND_ALERT_SEVERITY[c.alertType]);
      expect(TREND_ALERT_GROUP[c.alertType]).toBeDefined();
      expect(c.period).toBe("7d");
      expect(c.cooldownDays).toBe(DEFAULT_THRESHOLDS.warmupBacklog.cooldownDays);
    }
  });
});
