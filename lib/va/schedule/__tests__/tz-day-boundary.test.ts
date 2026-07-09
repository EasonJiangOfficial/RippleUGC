/**
 * tz-day-boundary.test.ts — adversarial tests for `startOfLocalDayUtc`, the
 * gap-TOLERANT local-day lower bound used by the runsheet + ICS feed
 * (refuter 1.1).
 *
 * The bug: some IANA zones spring forward AT LOCAL MIDNIGHT, so 00:00 does not
 * exist that day. The throwing `localMinToUtc(cal, 0, tz)` the runsheet used to
 * call therefore 500'd `/api/va/today` and the calendar feed for the entire
 * local spring-forward day. `startOfLocalDayUtc` must instead resolve the gap to
 * the TRANSITION INSTANT — the first wall minute that DOES exist (01:00) — while
 * remaining byte-identical to `localMinToUtc(cal, 0, …)` on every non-gap day.
 *
 * Every expected instant was computed independently against Intl.DateTimeFormat
 * and is pinned as a literal so a regression in the module (not the test)
 * surfaces. The negative half asserts that the OLD path genuinely throws.
 */
import { describe, it, expect } from "vitest";
import {
  startOfLocalDayUtc,
  localMinToUtc,
  instantToLocal,
  addCalendarDays,
} from "@/lib/va/schedule/tz";
import type { CalendarDate } from "@/lib/va/schedule/types";

/** The rendered wall-clock "H:MM" of an instant in `tz`. */
function wall(instant: Date, tz: string): string {
  const { min } = instantToLocal(instant, tz);
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

// Zones whose clocks jump 00:00 → 01:00 on the given date (midnight does not
// exist). One UTC-negative (Havana, Santiago) and one UTC-positive (Beirut) so
// the `Math.max` branch is exercised on both signs of offset.
const GAP_CASES: {
  tz: string;
  cal: CalendarDate;
  expectedIso: string;
}[] = [
  { tz: "America/Havana", cal: { year: 2026, month: 3, day: 8 }, expectedIso: "2026-03-08T05:00:00.000Z" },
  { tz: "America/Santiago", cal: { year: 2025, month: 9, day: 7 }, expectedIso: "2025-09-07T04:00:00.000Z" },
  { tz: "Asia/Beirut", cal: { year: 2026, month: 3, day: 29 }, expectedIso: "2026-03-28T22:00:00.000Z" },
];

describe("startOfLocalDayUtc — spring-forward-at-midnight (gap) zones", () => {
  for (const { tz, cal, expectedIso } of GAP_CASES) {
    it(`${tz} ${cal.year}-${cal.month}-${cal.day}: resolves midnight-gap to the transition instant (renders 01:00), never throws`, () => {
      let result: Date;
      expect(() => {
        result = startOfLocalDayUtc(cal, tz);
      }).not.toThrow();
      expect(result!.toISOString()).toBe(expectedIso);
      // The load-bearing property: it renders as the FIRST wall minute that
      // exists that local day — 01:00, NOT the previous day's 23:00.
      expect(wall(result!, tz)).toBe("1:00");
      expect(instantToLocal(result!, tz).cal).toEqual(cal);
    });

    it(`${tz} ${cal.year}-${cal.month}-${cal.day}: the OLD throwing localMinToUtc(0) path 500s here (proves the bug)`, () => {
      expect(() => localMinToUtc(cal, 0, tz)).toThrow(/nonexistent local time/);
    });
  }
});

describe("startOfLocalDayUtc — non-gap days equal localMinToUtc(cal, 0)", () => {
  const NON_GAP: { tz: string; cal: CalendarDate; expectedIso: string }[] = [
    // Ordinary DST-stable days.
    { tz: "UTC", cal: { year: 2026, month: 7, day: 8 }, expectedIso: "2026-07-08T00:00:00.000Z" },
    { tz: "America/Los_Angeles", cal: { year: 2026, month: 7, day: 8 }, expectedIso: "2026-07-08T07:00:00.000Z" },
    // A fall-back OVERLAP-at-midnight day (Beirut, Oct): midnight EXISTS, so the
    // helper must return the same valid instant localMinToUtc does (no throw).
    { tz: "Asia/Beirut", cal: { year: 2026, month: 10, day: 25 }, expectedIso: "2026-10-24T22:00:00.000Z" },
    // The US spring-forward day, which happens at 02:00 (NOT midnight) — midnight
    // is unaffected, so this is a normal boundary.
    { tz: "America/Los_Angeles", cal: { year: 2026, month: 3, day: 8 }, expectedIso: "2026-03-08T08:00:00.000Z" },
  ];

  for (const { tz, cal, expectedIso } of NON_GAP) {
    it(`${tz} ${cal.year}-${cal.month}-${cal.day}: exact instant + parity with localMinToUtc`, () => {
      const start = startOfLocalDayUtc(cal, tz);
      expect(start.toISOString()).toBe(expectedIso);
      // Byte-identical to the throwing helper on every day midnight exists.
      expect(start.getTime()).toBe(localMinToUtc(cal, 0, tz).getTime());
      expect(wall(start, tz)).toBe("0:00");
    });
  }
});

describe("startOfLocalDayUtc — day-window construction over a gap boundary", () => {
  it("Havana: [dayStart, dayEnd) spans exactly ~23h (one hour lost to spring-forward), both endpoints valid", () => {
    const cal: CalendarDate = { year: 2026, month: 3, day: 8 };
    const tz = "America/Havana";
    const dayStart = startOfLocalDayUtc(cal, tz);
    const dayEnd = startOfLocalDayUtc(addCalendarDays(cal, 1), tz);
    expect(dayStart.toISOString()).toBe("2026-03-08T05:00:00.000Z"); // 01:00 (gap)
    expect(dayEnd.toISOString()).toBe("2026-03-09T04:00:00.000Z"); // 00:00 next day (normal)
    // The local day loses an hour at the gap, so the UTC window is 23h wide, and
    // it is strictly ordered (a zero/negative window would drop the day's rows).
    const spanH = (dayEnd.getTime() - dayStart.getTime()) / 3_600_000;
    expect(spanH).toBe(23);
    expect(dayEnd.getTime()).toBeGreaterThan(dayStart.getTime());
  });

  it("UTC: a plain day is exactly 24h wide", () => {
    const cal: CalendarDate = { year: 2026, month: 7, day: 8 };
    const dayStart = startOfLocalDayUtc(cal, "UTC");
    const dayEnd = startOfLocalDayUtc(addCalendarDays(cal, 1), "UTC");
    expect((dayEnd.getTime() - dayStart.getTime()) / 3_600_000).toBe(24);
  });
});
