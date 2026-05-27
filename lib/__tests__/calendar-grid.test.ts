/**
 * Unit tests for the scheduler-calendar pure helpers.
 *
 * These cover the regressions that surfaced in the May 27 2026 report
 * where the picker "starts weirdly on the day before today":
 *
 *  - Today's cell highlights on the right local day even when the host
 *    is in a non-UTC timezone (timezone-bug guard).
 *  - The leading padding row starts on Sunday and lines up with the
 *    weekday header labels (week-start guard).
 *  - `isPastDay` is day-granular — i.e. ANY time on today's date is not
 *    "past", and yesterday is past regardless of clock time.
 *  - Month edges (start, end, leap day) are handled.
 *
 * Pure helpers — no DOM, runs in node env.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCalendarGrid,
  isAfterDay,
  isBeforeDay,
  isPastDay,
  isTodayCell,
  parseDatetimeLocal,
} from "../calendar-grid";

/* ─── buildCalendarGrid ─────────────────────────────────────────────────── */

describe("buildCalendarGrid", () => {
  it("starts on Sunday and ends on Saturday for May 2026", () => {
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    expect(grid[0].getDay()).toBe(0); // Sunday
    expect(grid[grid.length - 1].getDay()).toBe(6); // Saturday
  });

  it("places May 1 2026 (Fri) in the 6th cell — the Friday of the leading row", () => {
    // May 1 2026 is a Friday. With Sunday-start, the leading row is
    // Apr 26..May 2. So May 1 is at index 5 (Sun=0, Mon=1, ... Fri=5).
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    const may1 = grid[5];
    expect(may1.getFullYear()).toBe(2026);
    expect(may1.getMonth()).toBe(4); // May
    expect(may1.getDate()).toBe(1);
    expect(may1.getDay()).toBe(5); // Friday
  });

  it("the leading padding row is the previous month's tail (Apr 26..30, May 1..2)", () => {
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    const firstRow = grid.slice(0, 7);
    const labels = firstRow.map((d) => `${d.getMonth()}/${d.getDate()}`);
    expect(labels).toEqual([
      "3/26", // Apr 26 (Sun)
      "3/27",
      "3/28",
      "3/29",
      "3/30",
      "4/1", // May 1 (Fri)
      "4/2",
    ]);
  });

  it("contains today (May 27 2026 Wed) at the Wednesday column of the today row", () => {
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    const today = grid.find(
      (d) =>
        d.getFullYear() === 2026 && d.getMonth() === 4 && d.getDate() === 27,
    );
    expect(today).toBeDefined();
    expect(today!.getDay()).toBe(3); // Wednesday
  });

  it("handles February of a leap year (Feb 2024) including Feb 29", () => {
    const grid = buildCalendarGrid(new Date(2024, 1, 15));
    const feb29 = grid.find(
      (d) =>
        d.getFullYear() === 2024 && d.getMonth() === 1 && d.getDate() === 29,
    );
    expect(feb29).toBeDefined();
    expect(feb29!.getDay()).toBe(4); // Thursday
  });

  it("handles a month whose first day is Sunday — leading row is the month itself", () => {
    // Feb 1 2026 is a Sunday. The grid's first cell should be Feb 1.
    const grid = buildCalendarGrid(new Date(2026, 1, 1));
    expect(grid[0].getMonth()).toBe(1);
    expect(grid[0].getDate()).toBe(1);
  });

  it("handles a month whose last day is Saturday — trailing row has no next-month overflow", () => {
    // Jan 31 2026 is a Saturday. The grid's last cell should be Jan 31.
    const grid = buildCalendarGrid(new Date(2026, 0, 15));
    const last = grid[grid.length - 1];
    expect(last.getMonth()).toBe(0);
    expect(last.getDate()).toBe(31);
  });

  it("returns Date objects at local midnight so getDate() is the local calendar day", () => {
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    for (const d of grid) {
      expect(d.getHours()).toBe(0);
      expect(d.getMinutes()).toBe(0);
      expect(d.getSeconds()).toBe(0);
    }
  });
});

/* ─── isTodayCell ────────────────────────────────────────────────────────── */

describe("isTodayCell", () => {
  it("returns true when day and now share local Y/M/D", () => {
    const now = new Date(2026, 4, 27, 15, 30);
    const cell = new Date(2026, 4, 27);
    expect(isTodayCell(cell, now)).toBe(true);
  });

  it("returns false for yesterday — the regression the bug report describes", () => {
    const now = new Date(2026, 4, 27, 15, 30);
    const yesterday = new Date(2026, 4, 26);
    expect(isTodayCell(yesterday, now)).toBe(false);
  });

  it("returns false for tomorrow", () => {
    const now = new Date(2026, 4, 27, 15, 30);
    const tomorrow = new Date(2026, 4, 28);
    expect(isTodayCell(tomorrow, now)).toBe(false);
  });

  it("is true even when the cell is at midnight and `now` is near midnight", () => {
    // Cell at 00:00 local, "now" at 23:59 same day local — still today.
    const now = new Date(2026, 4, 27, 23, 59, 59);
    const cell = new Date(2026, 4, 27, 0, 0, 0);
    expect(isTodayCell(cell, now)).toBe(true);
  });
});

/* ─── isPastDay ──────────────────────────────────────────────────────────── */

describe("isPastDay", () => {
  it("today is NOT past, even at 23:59 local time", () => {
    const now = new Date(2026, 4, 27, 23, 59);
    const today = new Date(2026, 4, 27, 0, 0);
    expect(isPastDay(today, now)).toBe(false);
  });

  it("yesterday IS past", () => {
    const now = new Date(2026, 4, 27, 9, 0);
    const yesterday = new Date(2026, 4, 26, 23, 59);
    expect(isPastDay(yesterday, now)).toBe(true);
  });

  it("tomorrow is NOT past", () => {
    const now = new Date(2026, 4, 27, 9, 0);
    const tomorrow = new Date(2026, 4, 28, 0, 0);
    expect(isPastDay(tomorrow, now)).toBe(false);
  });

  it("crosses month boundary correctly — Apr 30 from May 1 is past", () => {
    const now = new Date(2026, 4, 1, 9, 0);
    const apr30 = new Date(2026, 3, 30, 0, 0);
    expect(isPastDay(apr30, now)).toBe(true);
  });
});

/* ─── isBeforeDay / isAfterDay ──────────────────────────────────────────── */

describe("isBeforeDay", () => {
  it("returns true when day is strictly before bound", () => {
    expect(
      isBeforeDay(new Date(2026, 4, 26), new Date(2026, 4, 27)),
    ).toBe(true);
  });

  it("returns false on the same day even at different times", () => {
    expect(
      isBeforeDay(new Date(2026, 4, 27, 0, 0), new Date(2026, 4, 27, 23, 59)),
    ).toBe(false);
  });

  it("returns false when day is strictly after bound", () => {
    expect(
      isBeforeDay(new Date(2026, 4, 28), new Date(2026, 4, 27)),
    ).toBe(false);
  });
});

describe("isAfterDay", () => {
  it("returns true when day is strictly after bound", () => {
    expect(
      isAfterDay(new Date(2026, 4, 28), new Date(2026, 4, 27)),
    ).toBe(true);
  });

  it("returns false on the same day even at different times", () => {
    expect(
      isAfterDay(new Date(2026, 4, 27, 23, 59), new Date(2026, 4, 27, 0, 0)),
    ).toBe(false);
  });

  it("returns false when day is strictly before bound", () => {
    expect(
      isAfterDay(new Date(2026, 4, 26), new Date(2026, 4, 27)),
    ).toBe(false);
  });
});

/* ─── parseDatetimeLocal ─────────────────────────────────────────────────── */

describe("parseDatetimeLocal", () => {
  it("returns null for empty input", () => {
    expect(parseDatetimeLocal("")).toBeNull();
  });

  it("parses 'YYYY-MM-DDTHH:MM' as LOCAL time", () => {
    const d = parseDatetimeLocal("2026-05-27T09:30")!;
    expect(d).not.toBeNull();
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(4); // May
    expect(d.getDate()).toBe(27);
    expect(d.getHours()).toBe(9);
    expect(d.getMinutes()).toBe(30);
  });

  it("parses a bare 'YYYY-MM-DD' as LOCAL midnight, NOT UTC", () => {
    // This is the regression — `new Date("2026-05-27")` returns UTC
    // midnight, which lands on May 26 in any negative-offset locale.
    // The local parser MUST return May 27 in local time.
    const d = parseDatetimeLocal("2026-05-27")!;
    expect(d).not.toBeNull();
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(4);
    expect(d.getDate()).toBe(27);
    expect(d.getHours()).toBe(0);
    expect(d.getMinutes()).toBe(0);
  });

  it("parses 'YYYY-MM-DDTHH:MM:SS' (with seconds) as LOCAL time", () => {
    const d = parseDatetimeLocal("2026-05-27T09:30:45")!;
    expect(d.getSeconds()).toBe(45);
  });

  it("falls back to the Date constructor for ISO strings with offset", () => {
    // Server-issued ISO strings include `Z` — these are unambiguous UTC
    // moments and the Date constructor handles them correctly.
    const d = parseDatetimeLocal("2026-05-27T03:00:00.000Z")!;
    expect(d).not.toBeNull();
    expect(d.getTime()).toBe(Date.UTC(2026, 4, 27, 3, 0, 0));
  });

  it("returns null for unparseable garbage", () => {
    expect(parseDatetimeLocal("not-a-date")).toBeNull();
  });
});

/* ─── Integration with a mocked clock ────────────────────────────────────── */

describe("isTodayCell + buildCalendarGrid with mocked clock = May 27 2026", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 27, 15, 30));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("flags exactly one cell as today (the 27th of the viewed month)", () => {
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    const todays = grid.filter((d) => isTodayCell(d, new Date()));
    expect(todays).toHaveLength(1);
    expect(todays[0].getDate()).toBe(27);
    expect(todays[0].getMonth()).toBe(4);
  });

  it("flags no cell as today when viewing a different month", () => {
    const grid = buildCalendarGrid(new Date(2026, 5, 15)); // June
    const todays = grid.filter((d) => isTodayCell(d, new Date()));
    expect(todays).toHaveLength(0);
  });

  it("does NOT mark the cell labelled '26' as today — guarding the off-by-one", () => {
    const grid = buildCalendarGrid(new Date(2026, 4, 27));
    const may26 = grid.find(
      (d) =>
        d.getFullYear() === 2026 && d.getMonth() === 4 && d.getDate() === 26,
    );
    expect(may26).toBeDefined();
    expect(isTodayCell(may26!, new Date())).toBe(false);
  });
});
