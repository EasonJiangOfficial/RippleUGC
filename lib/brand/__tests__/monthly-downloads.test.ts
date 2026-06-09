/**
 * Unit tests for the brand monthly-downloads period math
 * (`lib/brand/monthly-downloads.ts`).
 *
 * Pinned invariants:
 *  - A 30d window maps to the current calendar month; 90d to the trailing 3.
 *  - Year rollover (Jan → prior Decembers) is correct.
 *  - The month resolution is UTC-stable (a late-UTC-day clock still resolves the
 *    same month regardless of the host timezone offset baked into the Date).
 *  - `sumDownloadsForWindow` sums ONLY the in-window months, ignores out-of-window
 *    + clamps negative/NaN stored values, and returns 0 (the empty-state signal)
 *    when nothing in the window is set.
 */
import { describe, it, expect } from "vitest";
import {
  monthsInWindow,
  monthsForWindow,
  sumDownloadsForWindow,
  type DownloadsRow,
} from "@/lib/brand/monthly-downloads";

describe("monthsInWindow", () => {
  it("30d → 1 calendar month", () => {
    expect(monthsInWindow("30d")).toBe(1);
  });
  it("90d → 3 calendar months", () => {
    expect(monthsInWindow("90d")).toBe(3);
  });
});

describe("monthsForWindow", () => {
  it("30d → just the current UTC month", () => {
    const now = new Date("2026-06-09T12:00:00Z");
    expect(monthsForWindow("30d", now)).toEqual([{ year: 2026, month: 6 }]);
  });

  it("90d → current + prior 2 months, most-recent first", () => {
    const now = new Date("2026-06-09T12:00:00Z");
    expect(monthsForWindow("90d", now)).toEqual([
      { year: 2026, month: 6 },
      { year: 2026, month: 5 },
      { year: 2026, month: 4 },
    ]);
  });

  it("90d rolls over the year boundary (February → prior December)", () => {
    const now = new Date("2026-02-15T00:00:00Z");
    expect(monthsForWindow("90d", now)).toEqual([
      { year: 2026, month: 2 },
      { year: 2026, month: 1 },
      { year: 2025, month: 12 },
    ]);
  });

  it("90d in January spans two year rollovers", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(monthsForWindow("90d", now)).toEqual([
      { year: 2026, month: 1 },
      { year: 2025, month: 12 },
      { year: 2025, month: 11 },
    ]);
  });

  it("resolves the month in UTC (a 23:59 UTC clock stays in the same month)", () => {
    // Late on the last UTC day of June — still June in UTC.
    const now = new Date("2026-06-30T23:59:59Z");
    expect(monthsForWindow("30d", now)).toEqual([{ year: 2026, month: 6 }]);
  });

  it("resolves the FIRST UTC instant of a month to that month (boundary)", () => {
    const now = new Date("2026-07-01T00:00:00.000Z");
    expect(monthsForWindow("30d", now)).toEqual([{ year: 2026, month: 7 }]);
  });
});

describe("sumDownloadsForWindow", () => {
  const NOW = new Date("2026-06-09T12:00:00Z");

  const rows: DownloadsRow[] = [
    { year: 2026, month: 6, downloads: 1000 }, // current
    { year: 2026, month: 5, downloads: 500 }, // -1
    { year: 2026, month: 4, downloads: 300 }, // -2
    { year: 2026, month: 3, downloads: 999 }, // -3 (out of 90d)
    { year: 2025, month: 6, downloads: 7777 }, // a year ago (out)
  ];

  it("30d sums only the current month", () => {
    expect(sumDownloadsForWindow(rows, "30d", NOW)).toBe(1000);
  });

  it("90d sums the trailing 3 months and excludes older ones", () => {
    expect(sumDownloadsForWindow(rows, "90d", NOW)).toBe(1000 + 500 + 300);
  });

  it("returns 0 when no in-window month has a row (empty-state signal)", () => {
    const onlyOld: DownloadsRow[] = [{ year: 2024, month: 1, downloads: 50 }];
    expect(sumDownloadsForWindow(onlyOld, "30d", NOW)).toBe(0);
    expect(sumDownloadsForWindow(onlyOld, "90d", NOW)).toBe(0);
  });

  it("returns 0 for an empty rows array", () => {
    expect(sumDownloadsForWindow([], "90d", NOW)).toBe(0);
  });

  it("clamps a negative stored value to 0 (defensive)", () => {
    const bad: DownloadsRow[] = [{ year: 2026, month: 6, downloads: -100 }];
    expect(sumDownloadsForWindow(bad, "30d", NOW)).toBe(0);
  });

  it("ignores a NaN stored value", () => {
    const bad: DownloadsRow[] = [
      { year: 2026, month: 6, downloads: Number.NaN },
      { year: 2026, month: 5, downloads: 200 },
    ];
    expect(sumDownloadsForWindow(bad, "90d", NOW)).toBe(200);
  });

  it("floors a fractional stored value", () => {
    const frac: DownloadsRow[] = [{ year: 2026, month: 6, downloads: 10.9 }];
    expect(sumDownloadsForWindow(frac, "30d", NOW)).toBe(10);
  });

  it("does not double-count a duplicate same-month row beyond summation", () => {
    // The DB unique key prevents dupes, but the math must still just sum.
    const dup: DownloadsRow[] = [
      { year: 2026, month: 6, downloads: 100 },
      { year: 2026, month: 6, downloads: 100 },
    ];
    expect(sumDownloadsForWindow(dup, "30d", NOW)).toBe(200);
  });
});
