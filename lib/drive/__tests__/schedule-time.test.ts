import { describe, it, expect } from "vitest";
import {
  getNextScheduleTime,
  parseCustomTimes,
} from "@/lib/drive/schedule-time";

/**
 * Slot times are built with Date#setHours (worker-local time), so we assert
 * against LOCAL getters (getHours / getDate) rather than toISOString() — that
 * keeps these tests independent of the runner's timezone. `now` and
 * `lastScheduledAt` are constructed with the local Date(year, monthIdx, …)
 * form for the same reason.
 */

// Simulate the worker loop: each scheduled video becomes the next call's
// `lastScheduledAt`, exactly like processDriveWatchFolder() does.
function scheduleBatch(opts: {
  customTimes: string | null;
  scheduleInterval: number | null;
  scheduleStartTime: string | null;
  firstLast: Date;
  dailyVideos: number;
  now: Date;
  count: number;
}): Date[] {
  const out: Date[] = [];
  let last = opts.firstLast;
  for (let i = 0; i < opts.count; i++) {
    const t = getNextScheduleTime(
      opts.customTimes,
      opts.scheduleInterval,
      opts.scheduleStartTime,
      last,
      opts.dailyVideos,
      // custom mode ignores this; interval mode uses it — track real count
      i,
      opts.now,
    );
    expect(t).not.toBeNull();
    out.push(t!);
    last = t!;
  }
  return out;
}

describe("parseCustomTimes", () => {
  it("parses, filters invalid entries, and sorts ascending", () => {
    expect(parseCustomTimes('["17:00","09:00","13:00"]')).toEqual([
      "09:00",
      "13:00",
      "17:00",
    ]);
  });

  it("returns [] for null, non-array, garbage, or malformed slots", () => {
    expect(parseCustomTimes(null)).toEqual([]);
    expect(parseCustomTimes("not json")).toEqual([]);
    expect(parseCustomTimes('{"a":1}')).toEqual([]);
    expect(parseCustomTimes('["9:00","noon",""]')).toEqual([]); // need HH:MM
  });
});

describe("getNextScheduleTime — custom times", () => {
  it("fills EVERY slot each day, then rolls to the next day (regression: no collapse to slot[0])", () => {
    const now = new Date(2026, 5, 2, 7, 0, 0); // Jun 2, 07:00 local
    const last = new Date(2026, 5, 2, 6, 0, 0); // last post earlier today
    const times = scheduleBatch({
      customTimes: '["09:00","11:00","13:00","15:00","17:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: last,
      dailyVideos: 5,
      now,
      count: 7,
    });

    expect(times.map((t) => t.getHours())).toEqual([9, 11, 13, 15, 17, 9, 11]);
    // First five land on Jun 2, the overflow rolls to Jun 3 (NOT 5 days of 09:00)
    expect(times.map((t) => t.getDate())).toEqual([2, 2, 2, 2, 2, 3, 3]);
  });

  it("the old bug shape — 3 slots, 6 videos — now spreads 3/day instead of 1/day at slot[0]", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const times = scheduleBatch({
      customTimes: '["09:00","12:00","16:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: last,
      dailyVideos: 3,
      now,
      count: 6,
    });
    expect(times.map((t) => t.getHours())).toEqual([9, 12, 16, 9, 12, 16]);
    expect(times.map((t) => t.getDate())).toEqual([2, 2, 2, 3, 3, 3]);
  });

  it("queues after a pre-existing FUTURE post rather than double-booking earlier slots", () => {
    const now = new Date(2026, 5, 2, 8, 0, 0);
    const futureLast = new Date(2026, 5, 3, 16, 0, 0); // already scheduled tmrw 16:00
    const t = getNextScheduleTime(
      '["09:00","12:00","16:00"]',
      null,
      null,
      futureLast,
      3,
      0,
      now,
    )!;
    // Next free slot is the day AFTER the last existing post, first slot.
    expect(t.getDate()).toBe(4);
    expect(t.getHours()).toBe(9);
  });

  it("rolls to tomorrow's first slot when all of today's slots have passed", () => {
    const now = new Date(2026, 5, 2, 18, 0, 0); // 6pm, past every slot
    const last = new Date(2026, 5, 2, 16, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","12:00","16:00"]',
      null,
      null,
      last,
      3,
      3,
      now,
    )!;
    expect(t.getDate()).toBe(3);
    expect(t.getHours()).toBe(9);
  });

  it("skips a slot that falls inside the 5-minute publish buffer", () => {
    const now = new Date(2026, 5, 2, 8, 58, 0); // 08:58 → buffer ends 09:03
    const last = new Date(2026, 5, 2, 7, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","12:00"]',
      null,
      null,
      last,
      2,
      0,
      now,
    )!;
    // 09:00 is < now+5min, so the next usable slot today is 12:00.
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(12);
  });

  it("is independent of scheduledTodayCount in custom mode (slot list is the cadence)", () => {
    const now = new Date(2026, 5, 2, 7, 0, 0);
    const last = new Date(2026, 5, 2, 6, 0, 0);
    // Even with a huge scheduledTodayCount, custom mode still returns today's
    // next slot — it must NOT divert into the interval daily-limit branch.
    const t = getNextScheduleTime(
      '["09:00","11:00"]',
      null,
      null,
      last,
      2,
      999,
      now,
    )!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(9);
  });
});

describe("getNextScheduleTime — interval / default modes (unchanged)", () => {
  it("first post of the day uses the start time when it clears the buffer", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0); // before 09:00
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime(null, 180, "09:00", last, 5, 0, now)!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(9);
    expect(t.getMinutes()).toBe(0);
  });

  it("subsequent posts add the interval to the last scheduled time", () => {
    const now = new Date(2026, 5, 2, 9, 1, 0);
    const last = new Date(2026, 5, 2, 9, 0, 0);
    const t = getNextScheduleTime(null, 180, "09:00", last, 5, 1, now)!; // +3h
    expect(t.getHours()).toBe(12);
  });

  it("pushes to next day's start time once the daily limit is reached", () => {
    const now = new Date(2026, 5, 2, 14, 0, 0);
    const last = new Date(2026, 5, 2, 13, 0, 0);
    const t = getNextScheduleTime(null, 180, "09:00", last, 3, 3, now)!; // count==limit
    expect(t.getDate()).toBe(3);
    expect(t.getHours()).toBe(9);
  });

  it("empty / invalid customTimes fall through to interval mode", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime("[]", 180, "09:00", last, 5, 0, now)!;
    expect(t.getHours()).toBe(9); // interval first-post path, not null
  });
});
