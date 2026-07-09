/**
 * Unit tests for the pure Pause/Resume "break" math (lib/editor/breaks.ts):
 *   - summarizeSessionBreaks: open-break surfacing + session-scoped closed sums
 *   - computeSessionNetMs: max(0, (finish − start) − Σ closed breaks)
 *   - planBreakTransition: PAUSE/RESUME guards + idempotency
 *
 * All money-free — timestamps + counts only.
 */
import { describe, it, expect } from "vitest";
import {
  summarizeSessionBreaks,
  computeSessionNetMs,
  planBreakTransition,
  type BreakRow,
} from "@/lib/editor/breaks";

const t = (iso: string) => new Date(iso);

describe("summarizeSessionBreaks", () => {
  it("sums CLOSED breaks that started within the session and surfaces the OPEN one", () => {
    const start = t("2026-07-06T10:00:00Z");
    const breaks: BreakRow[] = [
      // in-session closed: 5 min
      { startedAt: t("2026-07-06T10:10:00Z"), endedAt: t("2026-07-06T10:15:00Z") },
      // in-session closed: 3 min
      { startedAt: t("2026-07-06T10:20:00Z"), endedAt: t("2026-07-06T10:23:00Z") },
      // OPEN break (paused)
      { startedAt: t("2026-07-06T10:30:00Z"), endedAt: null },
    ];
    const out = summarizeSessionBreaks(breaks, start);
    expect(out.closedMs).toBe(8 * 60_000);
    expect(out.closedCount).toBe(2);
    expect(out.openBreak?.startedAt).toEqual(t("2026-07-06T10:30:00Z"));
  });

  it("excludes CLOSED breaks that started BEFORE the session (prior revision round)", () => {
    const start = t("2026-07-06T10:00:00Z");
    const breaks: BreakRow[] = [
      // prior round — starts before session start → excluded
      { startedAt: t("2026-07-05T09:00:00Z"), endedAt: t("2026-07-05T09:30:00Z") },
      // this round — 4 min
      { startedAt: t("2026-07-06T10:05:00Z"), endedAt: t("2026-07-06T10:09:00Z") },
    ];
    const out = summarizeSessionBreaks(breaks, start);
    expect(out.closedMs).toBe(4 * 60_000);
    expect(out.closedCount).toBe(1);
  });

  it("drops a negative-duration (clock-skew) closed break", () => {
    const start = t("2026-07-06T10:00:00Z");
    const breaks: BreakRow[] = [
      { startedAt: t("2026-07-06T10:20:00Z"), endedAt: t("2026-07-06T10:10:00Z") },
    ];
    const out = summarizeSessionBreaks(breaks, start);
    expect(out.closedMs).toBe(0);
    expect(out.closedCount).toBe(0);
  });

  it("with a null session start, no closed break is in scope but an OPEN one still surfaces", () => {
    const breaks: BreakRow[] = [
      { startedAt: t("2026-07-06T10:10:00Z"), endedAt: t("2026-07-06T10:15:00Z") },
      { startedAt: t("2026-07-06T10:30:00Z"), endedAt: null },
    ];
    const out = summarizeSessionBreaks(breaks, null);
    // No session lower bound → no closed break is counted (documented contract),
    // guarding a defensive null-start FINISH from over-counting breaks.
    expect(out.closedMs).toBe(0);
    expect(out.closedCount).toBe(0);
    expect(out.openBreak).not.toBeNull();
  });
});

describe("computeSessionNetMs", () => {
  it("net = gross − closed breaks", () => {
    const start = t("2026-07-06T10:00:00Z");
    const finish = t("2026-07-06T11:00:00Z"); // 60 min
    expect(computeSessionNetMs(start, finish, 10 * 60_000)).toBe(50 * 60_000);
  });

  it("never returns negative (breaks exceed gross → clamps to 0)", () => {
    const start = t("2026-07-06T10:00:00Z");
    const finish = t("2026-07-06T10:05:00Z"); // 5 min
    expect(computeSessionNetMs(start, finish, 10 * 60_000)).toBe(0);
  });

  it("returns 0 when the session never started", () => {
    expect(computeSessionNetMs(null, t("2026-07-06T11:00:00Z"), 0)).toBe(0);
  });
});

describe("planBreakTransition · PAUSE", () => {
  it("opens a break for an IN_PROGRESS row with no open break", () => {
    const plan = planBreakTransition({ editorState: "IN_PROGRESS", hasOpenBreak: false }, "PAUSE");
    expect(plan).toEqual({ ok: true, idempotent: false, op: "OPEN" });
  });

  it("is an idempotent no-op when already paused", () => {
    const plan = planBreakTransition({ editorState: "IN_PROGRESS", hasOpenBreak: true }, "PAUSE");
    expect(plan).toEqual({ ok: true, idempotent: true, op: "OPEN" });
  });

  it("rejects PAUSE on a NOT_STARTED row (409)", () => {
    const plan = planBreakTransition({ editorState: "NOT_STARTED", hasOpenBreak: false }, "PAUSE");
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });

  it("rejects PAUSE on a DONE row (409)", () => {
    const plan = planBreakTransition({ editorState: "DONE", hasOpenBreak: false }, "PAUSE");
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });
});

describe("planBreakTransition · RESUME", () => {
  it("closes the open break for an IN_PROGRESS row", () => {
    const plan = planBreakTransition({ editorState: "IN_PROGRESS", hasOpenBreak: true }, "RESUME");
    expect(plan).toEqual({ ok: true, idempotent: false, op: "CLOSE" });
  });

  it("is an idempotent no-op when there is no open break", () => {
    const plan = planBreakTransition({ editorState: "IN_PROGRESS", hasOpenBreak: false }, "RESUME");
    expect(plan).toEqual({ ok: true, idempotent: true, op: "CLOSE" });
  });

  it("rejects RESUME with an open break on a row no longer IN_PROGRESS (409)", () => {
    const plan = planBreakTransition({ editorState: "DONE", hasOpenBreak: true }, "RESUME");
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });
});
