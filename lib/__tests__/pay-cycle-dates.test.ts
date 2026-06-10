/**
 * lib/pay-cycle-dates.ts — shared window helpers for pay-cycle creation.
 *
 * Pins:
 *   1. presetCycleEndYmd derives the prefill end date for each preset
 *      cadence (weekly +7d, biweekly +14d, monthly +1 calendar month with
 *      end-of-month clamping, matching the auto-rollover's month math).
 *   2. customCycleTooLong enforces the CUSTOM length cap with an exact
 *      boundary: exactly CUSTOM_CYCLE_MAX_DAYS is allowed, anything past
 *      it is rejected.
 */
import { describe, it, expect } from "vitest";
import {
  CUSTOM_CYCLE_MAX_DAYS,
  customCycleTooLong,
  isPresetFrequency,
  presetCycleEndYmd,
} from "@/lib/pay-cycle-dates";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("presetCycleEndYmd", () => {
  it("WEEKLY adds 7 days", () => {
    expect(presetCycleEndYmd("2026-07-01", "WEEKLY")).toBe("2026-07-08");
  });

  it("BIWEEKLY adds 14 days", () => {
    expect(presetCycleEndYmd("2026-07-01", "BIWEEKLY")).toBe("2026-07-15");
  });

  it("WEEKLY crosses a month boundary correctly", () => {
    expect(presetCycleEndYmd("2026-07-28", "WEEKLY")).toBe("2026-08-04");
  });

  it("MONTHLY adds one calendar month", () => {
    expect(presetCycleEndYmd("2026-07-15", "MONTHLY")).toBe("2026-08-15");
  });

  it("MONTHLY clamps Jan 31 to Feb 28 (no overflow into March)", () => {
    expect(presetCycleEndYmd("2026-01-31", "MONTHLY")).toBe("2026-02-28");
  });

  it("MONTHLY clamps Jan 31 to Feb 29 in a leap year", () => {
    expect(presetCycleEndYmd("2024-01-31", "MONTHLY")).toBe("2024-02-29");
  });

  it("MONTHLY rolls Dec into January of the next year", () => {
    expect(presetCycleEndYmd("2026-12-10", "MONTHLY")).toBe("2027-01-10");
  });

  it("returns null for an invalid start string", () => {
    expect(presetCycleEndYmd("not-a-date", "WEEKLY")).toBeNull();
    expect(presetCycleEndYmd("", "MONTHLY")).toBeNull();
  });
});

describe("customCycleTooLong", () => {
  const start = new Date("2026-07-01T00:00:00.000Z");

  it("allows a 1-day window", () => {
    expect(customCycleTooLong(start, new Date(start.getTime() + DAY_MS))).toBe(
      false,
    );
  });

  it("allows a window of exactly CUSTOM_CYCLE_MAX_DAYS", () => {
    const end = new Date(start.getTime() + CUSTOM_CYCLE_MAX_DAYS * DAY_MS);
    expect(customCycleTooLong(start, end)).toBe(false);
  });

  it("rejects one millisecond past the cap", () => {
    const end = new Date(
      start.getTime() + CUSTOM_CYCLE_MAX_DAYS * DAY_MS + 1,
    );
    expect(customCycleTooLong(start, end)).toBe(true);
  });

  it("rejects a multi-year fat-finger window", () => {
    expect(customCycleTooLong(start, new Date("2030-07-01T00:00:00.000Z"))).toBe(
      true,
    );
  });
});

describe("isPresetFrequency", () => {
  it("treats the three cadences as presets and CUSTOM as not", () => {
    expect(isPresetFrequency("WEEKLY")).toBe(true);
    expect(isPresetFrequency("BIWEEKLY")).toBe(true);
    expect(isPresetFrequency("MONTHLY")).toBe(true);
    expect(isPresetFrequency("CUSTOM")).toBe(false);
  });
});
