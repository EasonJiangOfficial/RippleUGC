/**
 * nextAutoCycleWindow — pure UTC window math for auto-created pay cycles.
 *
 * Semantics under test (see lib/pay-cycle-dates.ts):
 *  - anchor set: periodStart = max(lastEnd, latest anchor boundary <= now),
 *    periodEnd = next anchor boundary (BIWEEKLY: full 14 days from an aligned
 *    start). Misaligned starts produce a SHORT alignment stub; coverage never
 *    backfills past the current anchor period.
 *  - anchor null: legacy rolling behavior — start at lastEnd (or now), add
 *    exactly one period, preserving time-of-day.
 *  - the returned window always covers `now` and never starts before lastEnd,
 *    so auto-creation is idempotent per day and can never overlap an
 *    existing cycle.
 *
 * Weekday facts used below (all UTC): 2026-06-08 is a Monday, 2026-06-09 a
 * Tuesday, 2026-06-10 a Wednesday.
 */
import { describe, it, expect } from "vitest";
import {
  clampAnchorWeekday,
  clampMonthlyAnchorDay,
  nextAutoCycleWindow,
} from "@/lib/pay-cycle-dates";

const d = (iso: string) => new Date(iso);

describe("nextAutoCycleWindow — MONTHLY with anchor", () => {
  it("steady state: aligned lastEnd rolls a full month from the anchor", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-07-01T00:00:00.000Z"),
      now: d("2026-07-01T05:15:00.000Z"),
      anchorDay: 1,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-07-01T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-08-01T00:00:00.000Z");
  });

  it("first cycle (no lastEnd) starts at the latest anchor boundary covering now", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: null,
      now: d("2026-06-10T12:00:00.000Z"),
      anchorDay: 15,
      anchorWeekday: null,
    });
    // Anchor day 15, now = June 10 → the cycle covering now is May 15-Jun 15.
    expect(w.periodStart.toISOString()).toBe("2026-05-15T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-15T00:00:00.000Z");
  });

  it("a manual cycle ending mid-period produces a short alignment stub (no gap, no overlap)", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-06-05T12:00:00.000Z"),
      now: d("2026-06-10T05:15:00.000Z"),
      anchorDay: 1,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-05T12:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("never backfills: a lastEnd older than the current anchor period starts at the current boundary", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-04-20T00:00:00.000Z"),
      now: d("2026-06-10T05:15:00.000Z"),
      anchorDay: 1,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("anchor day 28 crosses February without clamping ambiguity (28 exists in every month)", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-01-28T00:00:00.000Z"),
      now: d("2026-01-28T06:00:00.000Z"),
      anchorDay: 28,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-01-28T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-02-28T00:00:00.000Z");

    const next = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: w.periodEnd,
      now: d("2026-02-28T06:00:00.000Z"),
      anchorDay: 28,
      anchorWeekday: null,
    });
    expect(next.periodEnd.toISOString()).toBe("2026-03-28T00:00:00.000Z");
  });

  it("an out-of-range anchor day (31) is clamped to 28", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: null,
      now: d("2026-06-10T00:00:00.000Z"),
      anchorDay: 31,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-05-28T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-28T00:00:00.000Z");
  });

  it("rolls the year over (December anchor period ends in January)", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-12-01T00:00:00.000Z"),
      now: d("2026-12-15T00:00:00.000Z"),
      anchorDay: 1,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("nextAutoCycleWindow — MONTHLY legacy (anchor null)", () => {
  it("rolls exactly one UTC month from lastEnd, preserving time-of-day", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-03-15T08:30:00.000Z"),
      now: d("2026-06-10T00:00:00.000Z"),
      anchorDay: null,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-03-15T08:30:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-04-15T08:30:00.000Z");
  });

  it("clamps end-of-month (Jan 31 + 1 month = Feb 28, never Mar 2/3)", () => {
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: d("2026-01-31T12:00:00.000Z"),
      now: d("2026-06-10T00:00:00.000Z"),
      anchorDay: null,
      anchorWeekday: null,
    });
    expect(w.periodEnd.toISOString()).toBe("2026-02-28T12:00:00.000Z");
  });

  it("with no cycles at all, starts at the UTC day boundary (deterministic first cycle)", () => {
    // Race-idempotency (Codex review): a first-ever cycle must not derive
    // periodStart from now's exact time, or two concurrent runs insert two
    // different overlapping cycles. Day-truncation makes both runs compute
    // the SAME periodStart so the unique constraint catches the loser.
    const now = d("2026-06-10T09:00:00.000Z");
    const w = nextAutoCycleWindow({
      frequency: "MONTHLY",
      lastEnd: null,
      now,
      anchorDay: null,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-10T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-07-10T00:00:00.000Z");
  });

  it("two concurrent first runs compute identical windows (race fixture)", () => {
    const a = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: null,
      now: d("2026-06-10T09:00:00.123Z"),
      anchorDay: null,
      anchorWeekday: null,
    });
    const b = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: null,
      now: d("2026-06-10T17:42:51.987Z"),
      anchorDay: null,
      anchorWeekday: null,
    });
    expect(a.periodStart.toISOString()).toBe(b.periodStart.toISOString());
    expect(a.periodEnd.toISOString()).toBe(b.periodEnd.toISOString());
  });
});

describe("nextAutoCycleWindow — WEEKLY with anchor", () => {
  it("first cycle starts on the latest anchor weekday covering now (Monday default)", () => {
    const w = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: null,
      now: d("2026-06-10T05:15:00.000Z"), // Wednesday
      anchorDay: null,
      anchorWeekday: 1, // Monday
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-08T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-15T00:00:00.000Z");
  });

  it("aligned steady state runs Monday to Monday", () => {
    const w = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: d("2026-06-08T00:00:00.000Z"), // Monday midnight
      now: d("2026-06-08T05:15:00.000Z"),
      anchorDay: null,
      anchorWeekday: 1,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-08T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-15T00:00:00.000Z");
  });

  it("a misaligned lastEnd produces a stub that ends on the next anchor weekday", () => {
    const w = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: d("2026-06-09T00:00:00.000Z"), // Tuesday
      now: d("2026-06-10T05:15:00.000Z"),
      anchorDay: null,
      anchorWeekday: 1,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-09T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-15T00:00:00.000Z"); // next Monday
  });

  it("supports Sunday (weekday 0) as a valid anchor", () => {
    const w = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: null,
      now: d("2026-06-10T05:15:00.000Z"), // Wednesday
      anchorDay: null,
      anchorWeekday: 0,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-07T00:00:00.000Z"); // Sunday
    expect(w.periodEnd.toISOString()).toBe("2026-06-14T00:00:00.000Z");
  });
});

describe("nextAutoCycleWindow — BIWEEKLY with anchor", () => {
  it("aligned start runs a full 14 days", () => {
    const w = nextAutoCycleWindow({
      frequency: "BIWEEKLY",
      lastEnd: d("2026-06-08T00:00:00.000Z"), // Monday midnight
      now: d("2026-06-08T06:00:00.000Z"),
      anchorDay: null,
      anchorWeekday: 1,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-08T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-22T00:00:00.000Z");
  });

  it("misaligned start stubs to the next anchor weekday, then 14-day blocks run from there", () => {
    const stub = nextAutoCycleWindow({
      frequency: "BIWEEKLY",
      lastEnd: d("2026-06-09T00:00:00.000Z"), // Tuesday
      now: d("2026-06-10T05:15:00.000Z"),
      anchorDay: null,
      anchorWeekday: 1,
    });
    expect(stub.periodStart.toISOString()).toBe("2026-06-09T00:00:00.000Z");
    expect(stub.periodEnd.toISOString()).toBe("2026-06-15T00:00:00.000Z");

    const next = nextAutoCycleWindow({
      frequency: "BIWEEKLY",
      lastEnd: stub.periodEnd,
      now: d("2026-06-15T05:15:00.000Z"),
      anchorDay: null,
      anchorWeekday: 1,
    });
    expect(next.periodStart.toISOString()).toBe("2026-06-15T00:00:00.000Z");
    expect(next.periodEnd.toISOString()).toBe("2026-06-29T00:00:00.000Z");
  });
});

describe("nextAutoCycleWindow — WEEKLY/BIWEEKLY legacy (anchor null)", () => {
  it("WEEKLY rolls 7 days from lastEnd preserving time-of-day", () => {
    const w = nextAutoCycleWindow({
      frequency: "WEEKLY",
      lastEnd: d("2026-06-03T10:00:00.000Z"),
      now: d("2026-06-10T00:00:00.000Z"),
      anchorDay: null,
      anchorWeekday: null,
    });
    expect(w.periodStart.toISOString()).toBe("2026-06-03T10:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2026-06-10T10:00:00.000Z");
  });

  it("BIWEEKLY rolls 14 days from lastEnd", () => {
    const w = nextAutoCycleWindow({
      frequency: "BIWEEKLY",
      lastEnd: d("2026-06-01T00:00:00.000Z"),
      now: d("2026-06-15T00:00:00.000Z"),
      anchorDay: null,
      anchorWeekday: null,
    });
    expect(w.periodEnd.toISOString()).toBe("2026-06-15T00:00:00.000Z");
  });
});

describe("nextAutoCycleWindow — invariants (anchored)", () => {
  const cases = [
    { frequency: "MONTHLY" as const, anchorDay: 10, anchorWeekday: null },
    { frequency: "WEEKLY" as const, anchorDay: null, anchorWeekday: 4 },
    { frequency: "BIWEEKLY" as const, anchorDay: null, anchorWeekday: 2 },
  ];
  const lastEnds = [
    null,
    d("2026-05-01T00:00:00.000Z"),
    d("2026-06-09T13:37:00.000Z"),
    d("2026-06-10T05:00:00.000Z"),
  ];
  const now = d("2026-06-10T05:15:00.000Z");

  it("the window always covers now and never starts before lastEnd", () => {
    for (const c of cases) {
      for (const lastEnd of lastEnds) {
        const w = nextAutoCycleWindow({ ...c, lastEnd, now });
        expect(w.periodStart.getTime()).toBeLessThanOrEqual(now.getTime());
        expect(w.periodEnd.getTime()).toBeGreaterThan(now.getTime());
        if (lastEnd) {
          // No overlap with any existing cycle: every existing periodEnd is
          // <= lastEnd <= periodStart, and upper bounds are exclusive.
          expect(w.periodStart.getTime()).toBeGreaterThanOrEqual(
            lastEnd.getTime(),
          );
        }
      }
    }
  });
});

describe("anchor clamping helpers", () => {
  it("clampMonthlyAnchorDay clamps to 1-28 and defaults garbage to 1", () => {
    expect(clampMonthlyAnchorDay(0)).toBe(1);
    expect(clampMonthlyAnchorDay(1)).toBe(1);
    expect(clampMonthlyAnchorDay(28)).toBe(28);
    expect(clampMonthlyAnchorDay(29)).toBe(28);
    expect(clampMonthlyAnchorDay(31)).toBe(28);
    expect(clampMonthlyAnchorDay(-5)).toBe(1);
    expect(clampMonthlyAnchorDay(Number.NaN)).toBe(1);
    expect(clampMonthlyAnchorDay(15.9)).toBe(15);
  });

  it("clampAnchorWeekday keeps 0-6 and defaults anything else to Monday (1)", () => {
    expect(clampAnchorWeekday(0)).toBe(0);
    expect(clampAnchorWeekday(6)).toBe(6);
    expect(clampAnchorWeekday(7)).toBe(1);
    expect(clampAnchorWeekday(-1)).toBe(1);
    expect(clampAnchorWeekday(Number.NaN)).toBe(1);
  });
});
