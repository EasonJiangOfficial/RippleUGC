/**
 * lib/discord/commands/when — the `/remind when:` date-phrase parser.
 *
 * Pinned to a KNOWN reference day (2026-08-09, a Sunday) so weekday arithmetic
 * is asserted against a real calendar rather than "whatever today is".
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { parseWhenPhrase, utcCalendarDate, MAX_RELATIVE_DAYS } from "../when";

/** 2026-08-09 is a SUNDAY. Every weekday case below depends on that. */
const SUNDAY = "2026-08-09";

function on(phrase: string, today = SUNDAY) {
  return parseWhenPhrase(phrase, today);
}

describe("parseWhenPhrase", () => {
  afterEach(() => vi.useRealTimers());

  it("passes an exact YYYY-MM-DD through UNCHANGED", () => {
    expect(on("2026-12-25")).toEqual({ date: "2026-12-25", error: null });
    // …and does not shift it relative to `today`, in either direction.
    expect(on("2026-01-01")).toEqual({ date: "2026-01-01", error: null });
  });

  it("rejects a real-looking but nonexistent date (delegates to the shared validator)", () => {
    const r = on("2026-02-30");
    expect(r.date).toBeNull();
    expect(r.error).toContain("2026-02-30");
  });

  it("resolves today / tomorrow", () => {
    expect(on("today").date).toBe(SUNDAY);
    expect(on("TODAY").date).toBe(SUNDAY);
    expect(on("tomorrow").date).toBe("2026-08-10");
    expect(on("tmr").date).toBe("2026-08-10");
  });

  it("resolves day and week offsets in every accepted spelling", () => {
    for (const phrase of ["3d", "+3d", "3 days", "in 3 days", "3 day"]) {
      expect(on(phrase), phrase).toEqual({ date: "2026-08-12", error: null });
    }
    for (const phrase of ["2w", "+2w", "2 weeks", "in 2 weeks"]) {
      expect(on(phrase), phrase).toEqual({ date: "2026-08-23", error: null });
    }
  });

  it("crosses a month boundary correctly", () => {
    expect(on("30d").date).toBe("2026-09-08");
  });

  it("resolves a weekday to the NEXT one, strictly after today", () => {
    // Today is Sunday. "friday" must be the coming Friday (the 14th).
    expect(on("friday").date).toBe("2026-08-14");
    expect(on("fri").date).toBe("2026-08-14");
    expect(on("next friday").date).toBe("2026-08-14");
    expect(on("monday").date).toBe("2026-08-10");
  });

  it("a weekday equal to TODAY means next week, never today", () => {
    // The reading that fires the reminder the instant it is set is never meant.
    expect(on("sunday").date).toBe("2026-08-16");
    expect(on("sun").date).toBe("2026-08-16");
  });

  it("rejects 0d rather than silently meaning today", () => {
    const r = on("0d");
    expect(r.date).toBeNull();
    expect(r.error).toContain("today");
  });

  it("rejects an offset beyond the cap", () => {
    expect(on(`${MAX_RELATIVE_DAYS}d`).date).not.toBeNull();
    const r = on(`${MAX_RELATIVE_DAYS + 1}d`);
    expect(r.date).toBeNull();
    expect(r.error).toContain("exact date");
  });

  it("NEVER silently defaults to today on unreadable input", () => {
    for (const junk of ["", "   ", "whenever", "next month", "the 14th", "2026/08/14", "yesterday"]) {
      const r = parseWhenPhrase(junk, SUNDAY);
      expect(r.date, junk).toBeNull();
      expect(r.error, junk).toBeTruthy();
    }
  });

  it("returns an error (never throws) on non-string input", () => {
    for (const junk of [null, undefined, 42, {}, []]) {
      const r = parseWhenPhrase(junk, SUNDAY);
      expect(r.date).toBeNull();
      expect(r.error).toBeTruthy();
    }
  });

  it("never returns a value that isn't a wall-clock YYYY-MM-DD", () => {
    for (const phrase of ["today", "tomorrow", "3d", "2w", "friday", "2026-12-25"]) {
      const r = parseWhenPhrase(phrase, SUNDAY);
      expect(r.date, phrase).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe("utcCalendarDate", () => {
  it("uses UTC getters, so it does not day-shift with the process timezone", () => {
    // 2026-08-09T23:30Z is still the 9th in UTC even though it is the 10th in
    // several real timezones — pinning to UTC is what makes the caveat in
    // when.ts's header a single statable sentence.
    expect(utcCalendarDate(new Date("2026-08-09T23:30:00Z"))).toBe("2026-08-09");
    expect(utcCalendarDate(new Date("2026-08-10T00:30:00Z"))).toBe("2026-08-10");
  });

  it("zero-pads month and day", () => {
    expect(utcCalendarDate(new Date("2026-01-02T12:00:00Z"))).toBe("2026-01-02");
  });

  it("defaults to now", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-09T12:00:00Z"));
    expect(utcCalendarDate()).toBe("2026-08-09");
  });
});
