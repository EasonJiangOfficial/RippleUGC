/**
 * DAYS_OF_MONTH auto-cycle cadence — pay on a brand-chosen set of days of the
 * month (e.g. the 10th / 20th / 30th). Pure UTC calendar math: each window runs
 * from one pay date to the next, with days past the month length clamped to the
 * last day (Feb has no 30th → the 28th/29th).
 */
import { describe, it, expect } from "vitest";
import { sanitizeAnchorDays, nextAutoCycleWindow } from "@/lib/pay-cycle-dates";

const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

describe("sanitizeAnchorDays", () => {
  it("dedupes, sorts ascending, and keeps only 1-31", () => {
    expect(sanitizeAnchorDays([30, 10, 20, 10])).toEqual([10, 20, 30]);
  });

  it("drops out-of-range, non-integer, and non-numeric values", () => {
    expect(sanitizeAnchorDays([0, 32, -5, 10.7, "20", null, 15])).toEqual([
      10, 15,
    ]);
  });

  it("returns [] for non-arrays / empty", () => {
    expect(sanitizeAnchorDays(undefined)).toEqual([]);
    expect(sanitizeAnchorDays(null)).toEqual([]);
    expect(sanitizeAnchorDays([])).toEqual([]);
  });
});

describe("nextAutoCycleWindow — DAYS_OF_MONTH [10, 20, 30]", () => {
  const days = [10, 20, 30];
  const win = (now: Date, lastEnd: Date | null = null) =>
    nextAutoCycleWindow({
      frequency: "DAYS_OF_MONTH",
      lastEnd,
      now,
      anchorDay: null,
      anchorWeekday: null,
      anchorDays: days,
    });

  it("mid-window: June 15 → [June 10, June 20)", () => {
    const { periodStart, periodEnd } = win(utc(2026, 6, 15));
    expect(periodStart).toEqual(utc(2026, 6, 10));
    expect(periodEnd).toEqual(utc(2026, 6, 20));
  });

  it("after the 20th: June 25 → [June 20, June 30)", () => {
    const { periodStart, periodEnd } = win(utc(2026, 6, 25));
    expect(periodStart).toEqual(utc(2026, 6, 20));
    expect(periodEnd).toEqual(utc(2026, 6, 30));
  });

  it("before the first pay date: June 5 → [May 30, June 10)", () => {
    const { periodStart, periodEnd } = win(utc(2026, 6, 5));
    expect(periodStart).toEqual(utc(2026, 5, 30));
    expect(periodEnd).toEqual(utc(2026, 6, 10));
  });

  it("month wrap: on the 30th → [June 30, July 10)", () => {
    const { periodStart, periodEnd } = win(utc(2026, 6, 30));
    expect(periodStart).toEqual(utc(2026, 6, 30));
    expect(periodEnd).toEqual(utc(2026, 7, 10));
  });

  it("year wrap: Dec 31 → [Dec 30, Jan 10 next year)", () => {
    const { periodStart, periodEnd } = win(utc(2026, 12, 31));
    expect(periodStart).toEqual(utc(2026, 12, 30));
    expect(periodEnd).toEqual(utc(2027, 1, 10));
  });

  it("February clamps the 30th to the 28th (2026 is not a leap year)", () => {
    // Feb 27 → latest pay date ≤ now is Feb 20; next is the clamped 28th.
    const a = win(utc(2026, 2, 27));
    expect(a.periodStart).toEqual(utc(2026, 2, 20));
    expect(a.periodEnd).toEqual(utc(2026, 2, 28));
    // On the clamped 28th → next pay date is Mar 10.
    const b = win(utc(2026, 2, 28));
    expect(b.periodStart).toEqual(utc(2026, 2, 28));
    expect(b.periodEnd).toEqual(utc(2026, 3, 10));
  });

  it("leap February clamps the 30th to the 29th (2028)", () => {
    const { periodStart, periodEnd } = win(utc(2028, 2, 29));
    expect(periodStart).toEqual(utc(2028, 2, 29));
    expect(periodEnd).toEqual(utc(2028, 3, 10));
  });

  it("a mid-period lastEnd stub starts at lastEnd, ends at the next pay date", () => {
    // Manual cycle ended June 12; next auto window aligns to the next pay date.
    const { periodStart, periodEnd } = win(utc(2026, 6, 15), utc(2026, 6, 12));
    expect(periodStart).toEqual(utc(2026, 6, 12));
    expect(periodEnd).toEqual(utc(2026, 6, 20));
  });

  it("always produces a window covering now (idempotent re-run)", () => {
    for (const d of [1, 9, 10, 11, 19, 20, 21, 29, 30, 31]) {
      const now = utc(2026, 7, d);
      const { periodStart, periodEnd } = win(now);
      expect(periodStart.getTime()).toBeLessThanOrEqual(now.getTime());
      expect(periodEnd.getTime()).toBeGreaterThan(now.getTime());
    }
  });

  it("falls back to a one-month rolling window when no valid days are set", () => {
    const { periodStart, periodEnd } = nextAutoCycleWindow({
      frequency: "DAYS_OF_MONTH",
      lastEnd: utc(2026, 6, 1),
      now: utc(2026, 6, 15),
      anchorDay: null,
      anchorWeekday: null,
      anchorDays: [],
    });
    expect(periodStart).toEqual(utc(2026, 6, 1));
    expect(periodEnd).toEqual(utc(2026, 7, 1));
  });
});
