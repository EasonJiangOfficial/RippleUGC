import { describe, it, expect } from "vitest";
import {
  todayLocalISODate,
  toDateTimeValue,
  fromDateTimeValue,
} from "@/lib/date-only";

describe("todayLocalISODate", () => {
  it("returns the LOCAL calendar day as YYYY-MM-DD (no UTC shift)", () => {
    const fixed = new Date(2026, 5, 28, 23, 30); // local Jun 28 2026, 23:30
    expect(todayLocalISODate(fixed)).toBe("2026-06-28");
  });

  it("zero-pads month and day", () => {
    expect(todayLocalISODate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("does NOT use toISOString (which would shift a late-night local date to the next UTC day)", () => {
    // A US-zone late-night date: local day must win, not the UTC day.
    const d = new Date(2026, 5, 28, 23, 59);
    expect(todayLocalISODate(d)).toBe("2026-06-28");
    expect(todayLocalISODate(d)).toBe(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    );
  });

  it("defaults to the real now and is always a valid YYYY-MM-DD", () => {
    expect(todayLocalISODate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("DateTimePicker bridge round-trip (no off-by-one)", () => {
  it("YYYY-MM-DD ⇄ YYYY-MM-DDT00:00 round-trips to the same day", () => {
    const v = "2026-06-28";
    expect(toDateTimeValue(v)).toBe("2026-06-28T00:00");
    expect(fromDateTimeValue(toDateTimeValue(v))).toBe(v);
  });

  it("keeps only the date part even when the picker emits a time (e.g. 09:00)", () => {
    expect(fromDateTimeValue("2026-06-28T09:00")).toBe("2026-06-28");
  });

  it("preserves empty in both directions", () => {
    expect(toDateTimeValue("")).toBe("");
    expect(fromDateTimeValue("")).toBe("");
  });
});
