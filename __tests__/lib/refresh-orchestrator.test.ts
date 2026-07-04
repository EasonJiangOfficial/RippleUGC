/**
 * Phase 2 — unified refresh orchestrator decision matrix.
 */
import { describe, it, expect } from "vitest";
import { decideRefreshOrchestrator } from "@/lib/refresh-orchestrator";

const HOUR = 6;
const dueAtTarget = new Date("2026-07-04T06:15:00.000Z");
const catchupLater = new Date("2026-07-04T09:30:00.000Z");
const beforeWindow = new Date("2026-07-04T04:00:00.000Z");
const ranEarlierToday = new Date("2026-07-04T06:05:00.000Z");

describe("decideRefreshOrchestrator — both jobs enabled", () => {
  it("runs both jobs at the target hour (due)", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: true,
      inspirationAutoRefresh: true,
      orchestratorHour: HOUR,
      now: dueAtTarget,
      lastRunAt: null,
    });
    expect(d).toEqual({
      run: true,
      reason: "due",
      jobs: { autoRefresh: true, inspirationRefresh: true },
    });
  });

  it("runs both jobs on same-day catch-up after a missed tick", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: true,
      inspirationAutoRefresh: true,
      orchestratorHour: HOUR,
      now: catchupLater,
      lastRunAt: null,
    });
    expect(d).toEqual({
      run: true,
      reason: "catchup",
      jobs: { autoRefresh: true, inspirationRefresh: true },
    });
  });
});

describe("decideRefreshOrchestrator — single job enabled", () => {
  it("runs only auto-refresh when inspiration is off", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: true,
      inspirationAutoRefresh: false,
      orchestratorHour: HOUR,
      now: dueAtTarget,
      lastRunAt: null,
    });
    expect(d).toEqual({
      run: true,
      reason: "due",
      jobs: { autoRefresh: true, inspirationRefresh: false },
    });
  });

  it("runs only inspiration when auto-refresh is off", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: false,
      inspirationAutoRefresh: true,
      orchestratorHour: HOUR,
      now: dueAtTarget,
      lastRunAt: null,
    });
    expect(d).toEqual({
      run: true,
      reason: "due",
      jobs: { autoRefresh: false, inspirationRefresh: true },
    });
  });
});

describe("decideRefreshOrchestrator — skip paths", () => {
  it("skips when both features are disabled", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: false,
      inspirationAutoRefresh: false,
      orchestratorHour: HOUR,
      now: dueAtTarget,
      lastRunAt: null,
    });
    expect(d).toEqual({ run: false, reason: "both-disabled" });
  });

  it("skips before the UTC window opens", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: true,
      inspirationAutoRefresh: true,
      orchestratorHour: HOUR,
      now: beforeWindow,
      lastRunAt: null,
    });
    expect(d).toEqual({ run: false, reason: "before-window" });
  });

  it("skips when orchestrator already ran today", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: true,
      inspirationAutoRefresh: true,
      orchestratorHour: HOUR,
      now: catchupLater,
      lastRunAt: ranEarlierToday,
    });
    expect(d).toEqual({ run: false, reason: "already-ran-today" });
  });

  it("skips on invalid orchestrator hour", () => {
    const d = decideRefreshOrchestrator({
      autoRefreshEnabled: true,
      inspirationAutoRefresh: true,
      orchestratorHour: 99,
      now: dueAtTarget,
      lastRunAt: null,
    });
    expect(d).toEqual({ run: false, reason: "invalid-hour" });
  });
});
