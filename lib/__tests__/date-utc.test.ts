/**
 * Tests for lib/date-utc.ts — the native UTC helpers that replaced dayjs.utc()
 * after the date-fns standardization (audit P2-10).
 */
import { describe, it, expect } from "vitest";
import {
  isSameUtcDay,
  utcDateKey,
  utcEndOfDay,
  utcShortLabel,
  utcStartOfDay,
  utcStartOfDayNDaysAgo,
} from "../date-utc";

describe("date-utc helpers", () => {
  // 2026-05-21T15:30:00Z
  const d = new Date(Date.UTC(2026, 4, 21, 15, 30, 0));

  it("utcStartOfDay returns UTC midnight of the same day", () => {
    expect(utcStartOfDay(d).toISOString()).toBe("2026-05-21T00:00:00.000Z");
  });

  it("utcEndOfDay returns the last UTC ms of the day", () => {
    expect(utcEndOfDay(d).toISOString()).toBe("2026-05-21T23:59:59.999Z");
  });

  it("utcStartOfDayNDaysAgo subtracts whole UTC days", () => {
    expect(utcStartOfDayNDaysAgo(7, d).toISOString()).toBe(
      "2026-05-14T00:00:00.000Z",
    );
  });

  it("utcStartOfDayNDaysAgo(0) is today's UTC midnight", () => {
    expect(utcStartOfDayNDaysAgo(0, d).getTime()).toBe(utcStartOfDay(d).getTime());
  });

  it("isSameUtcDay ignores time-of-day", () => {
    const sameDay = new Date(Date.UTC(2026, 4, 21, 1, 0, 0));
    const nextDay = new Date(Date.UTC(2026, 4, 22, 1, 0, 0));
    expect(isSameUtcDay(d, sameDay)).toBe(true);
    expect(isSameUtcDay(d, nextDay)).toBe(false);
  });

  it("utcDateKey formats as UTC YYYY-MM-DD", () => {
    expect(utcDateKey(d)).toBe("2026-05-21");
  });

  it("utcShortLabel formats as UTC 'MMM D'", () => {
    expect(utcShortLabel(d)).toBe("May 21");
    expect(utcShortLabel(new Date(Date.UTC(2026, 0, 3)))).toBe("Jan 3");
  });
});
