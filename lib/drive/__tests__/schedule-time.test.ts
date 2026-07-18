import { describe, it, expect } from "vitest";
import {
  getNextScheduleTime,
  parseCustomTimes,
  resolveEffectiveCustomSlots,
  startOfDayInstant,
  zonedWallTimeToUtc,
} from "@/lib/drive/schedule-time";

/**
 * For LEGACY (timeZone = null) cases, slot times are built in worker-local
 * time, so we assert against LOCAL getters (getHours / getDate) and construct
 * `now` / `lastScheduledAt` with the local Date(year, monthIdx, …) form — that
 * keeps those tests independent of the runner's timezone.
 *
 * For TIMEZONE cases the result is an absolute instant, so we construct inputs
 * with Date.UTC(...) and assert with getUTCHours / getUTCMinutes — also
 * runner-tz independent.
 */

const minuteKey = (d: Date): number => Math.floor(d.getTime() / 60000);

// Simulate the worker loop: in custom mode each scheduled video reserves its
// slot in `occupied` (exactly like processDriveWatchFolder() adds slotKey to
// occupiedSlotKeys); interval mode still threads `lastScheduledAt`. An optional
// `occupied` seed simulates posts that already exist on the campaign.
function scheduleBatch(opts: {
  customTimes: string | null;
  scheduleInterval: number | null;
  scheduleStartTime: string | null;
  firstLast: Date;
  dailyVideos: number;
  now: Date;
  count: number;
  timeZone?: string | null;
  occupied?: Date[];
}): Date[] {
  const out: Date[] = [];
  let last = opts.firstLast;
  const occupied = new Set<number>((opts.occupied ?? []).map(minuteKey));
  for (let i = 0; i < opts.count; i++) {
    const t = getNextScheduleTime(
      opts.customTimes,
      opts.scheduleInterval,
      opts.scheduleStartTime,
      last,
      opts.dailyVideos,
      i, // custom mode ignores this; interval mode uses it
      opts.timeZone ?? null,
      opts.now,
      occupied,
    );
    expect(t).not.toBeNull();
    out.push(t!);
    occupied.add(minuteKey(t!));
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

describe("zonedWallTimeToUtc", () => {
  const jun = { year: 2026, month: 6, day: 15 }; // DST in effect in US zones
  const jan = { year: 2026, month: 1, day: 15 }; // standard time in US zones

  it("maps US Eastern wall time → UTC with DST awareness", () => {
    // EDT (UTC-4) in June: 09:00 → 13:00 UTC
    expect(zonedWallTimeToUtc(jun, 9, 0, "America/New_York").getUTCHours()).toBe(13);
    // EST (UTC-5) in January: 09:00 → 14:00 UTC
    expect(zonedWallTimeToUtc(jan, 9, 0, "America/New_York").getUTCHours()).toBe(14);
  });

  it("maps US Pacific wall time → UTC (PDT, UTC-7)", () => {
    expect(zonedWallTimeToUtc(jun, 9, 0, "America/Los_Angeles").getUTCHours()).toBe(16);
  });

  it("handles a half-hour zone (Asia/Kolkata, UTC+5:30)", () => {
    const t = zonedWallTimeToUtc(jun, 9, 0, "Asia/Kolkata");
    expect(t.getUTCHours()).toBe(3);
    expect(t.getUTCMinutes()).toBe(30);
  });

  it("is identity for UTC", () => {
    const t = zonedWallTimeToUtc(jun, 9, 0, "UTC");
    expect(t.getUTCHours()).toBe(9);
    expect(t.getUTCMinutes()).toBe(0);
  });
});

describe("getNextScheduleTime — custom times (legacy worker-local, timeZone=null)", () => {
  it("fills EVERY slot each day, then rolls to the next day (regression: no collapse to slot[0])", () => {
    const now = new Date(2026, 5, 2, 7, 0, 0); // Jun 2, 07:00 local
    const last = new Date(2026, 5, 2, 6, 0, 0);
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
    expect(times.map((t) => t.getDate())).toEqual([2, 2, 2, 2, 2, 3, 3]);
  });

  it("3 slots, 6 videos — spreads 3/day instead of 1/day at slot[0]", () => {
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

  it("fills today's earliest open slot even when a far-future post exists (regression: 'goes long')", () => {
    // A post 10 days out used to drag the whole batch past it. The allocator
    // now ignores the campaign-wide max entirely: lastScheduledAt is far in the
    // future but the slot is OPEN, so the upload lands on TODAY's 09:00.
    const now = new Date(2026, 5, 2, 8, 0, 0);
    const futureLast = new Date(2026, 5, 12, 16, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","12:00","16:00"]', null, null, futureLast, 3, 0, null, now,
    )!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(9);
  });

  it("a far-future OCCUPIED slot (off the day's slots) does not block today's slots", () => {
    // The far-future post occupies Jun 12 00:30 — not one of [09,12,16], and on
    // another day — so it neither blocks nor caps today. Three uploads fill
    // Jun 2 09:00/12:00/16:00.
    const now = new Date(2026, 5, 2, 8, 0, 0);
    const times = scheduleBatch({
      customTimes: '["09:00","12:00","16:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: new Date(2026, 5, 2, 7, 0, 0),
      dailyVideos: 3,
      now,
      count: 3,
      occupied: [new Date(2026, 5, 12, 0, 30, 0)],
    });
    expect(times.map((t) => t.getDate())).toEqual([2, 2, 2]);
    expect(times.map((t) => t.getHours())).toEqual([9, 12, 16]);
  });

  it("skips slots already taken on a partially-filled day", () => {
    // Today's 09:00 and 16:00 are already taken → next upload uses 12:00, then
    // rolls to tomorrow's 09:00.
    const now = new Date(2026, 5, 2, 7, 0, 0);
    const times = scheduleBatch({
      customTimes: '["09:00","12:00","16:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: new Date(2026, 5, 2, 6, 0, 0),
      dailyVideos: 3,
      now,
      count: 2,
      occupied: [
        new Date(2026, 5, 2, 9, 0, 0),
        new Date(2026, 5, 2, 16, 0, 0),
      ],
    });
    expect(times.map((t) => t.getDate())).toEqual([2, 3]);
    expect(times.map((t) => t.getHours())).toEqual([12, 9]);
  });

  it("never double-books an occupied slot", () => {
    const now = new Date(2026, 5, 2, 7, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","12:00"]', null, null, new Date(2026, 5, 2, 6, 0, 0), 2, 0, null, now,
      new Set([Math.floor(new Date(2026, 5, 2, 9, 0, 0).getTime() / 60000)]),
    )!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(12); // 09:00 is taken → 12:00
  });

  it("two folders on one campaign share occupancy (no duplicate slots)", () => {
    // Folder A scheduled today's 09:00 and 12:00. Folder B, processing the SAME
    // campaign occupied set, takes 16:00 then tomorrow 09:00 — never re-using
    // 09:00/12:00 and never appending after a global max cursor.
    const now = new Date(2026, 5, 2, 8, 0, 0);
    const times = scheduleBatch({
      customTimes: '["09:00","12:00","16:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: new Date(2026, 5, 2, 12, 0, 0),
      dailyVideos: 3,
      now,
      count: 2,
      occupied: [
        new Date(2026, 5, 2, 9, 0, 0), // folder A
        new Date(2026, 5, 2, 12, 0, 0), // folder A
      ],
    });
    expect(times.map((t) => t.getDate())).toEqual([2, 3]);
    expect(times.map((t) => t.getHours())).toEqual([16, 9]);
  });

  it("caps the day at dailyVideos even when the slot list is longer (max videos/day)", () => {
    // 4 slots but dailyVideos=2 → only the earliest 2 slots fill per day.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const times = scheduleBatch({
      customTimes: '["09:00","12:00","16:00","20:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: new Date(2026, 5, 2, 5, 0, 0),
      dailyVideos: 2,
      now,
      count: 4,
    });
    expect(times.map((t) => t.getHours())).toEqual([9, 12, 9, 12]);
    expect(times.map((t) => t.getDate())).toEqual([2, 2, 3, 3]);
  });

  it("rolls to tomorrow's first slot when today's slots have passed", () => {
    const now = new Date(2026, 5, 2, 18, 0, 0);
    const last = new Date(2026, 5, 2, 16, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","12:00","16:00"]', null, null, last, 3, 3, null, now,
    )!;
    expect(t.getDate()).toBe(3);
    expect(t.getHours()).toBe(9);
  });

  it("skips a slot inside the 5-minute publish buffer", () => {
    const now = new Date(2026, 5, 2, 8, 58, 0); // buffer ends 09:03
    const last = new Date(2026, 5, 2, 7, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","12:00"]', null, null, last, 2, 0, null, now,
    )!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(12);
  });

  it("ignores scheduledTodayCount in custom mode (slot list is the cadence)", () => {
    const now = new Date(2026, 5, 2, 7, 0, 0);
    const last = new Date(2026, 5, 2, 6, 0, 0);
    const t = getNextScheduleTime(
      '["09:00","11:00"]', null, null, last, 2, 999, null, now,
    )!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(9);
  });
});

describe("getNextScheduleTime — custom times WITH a timezone", () => {
  it("interprets slots in the folder's zone (America/New_York → +4h to UTC in summer)", () => {
    // now = 10:00 UTC = 06:00 EDT on Jun 2 — before the 09:00 EDT slot.
    const now = new Date(Date.UTC(2026, 5, 2, 10, 0, 0));
    const last = new Date(Date.UTC(2026, 5, 2, 9, 0, 0)); // 05:00 EDT
    const times = scheduleBatch({
      customTimes: '["09:00","12:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: last,
      dailyVideos: 2,
      now,
      count: 3,
      timeZone: "America/New_York",
    });
    // 09:00 EDT = 13:00 UTC, 12:00 EDT = 16:00 UTC, then next day 09:00 EDT.
    expect(times.map((t) => t.getUTCHours())).toEqual([13, 16, 13]);
    expect(times.map((t) => t.getUTCDate())).toEqual([2, 2, 3]);
  });

  it("a Pacific creator's 9 AM is NOT scheduled at 09:00 UTC", () => {
    const now = new Date(Date.UTC(2026, 5, 2, 12, 0, 0)); // 05:00 PDT
    const last = new Date(Date.UTC(2026, 5, 2, 11, 0, 0));
    const t = getNextScheduleTime(
      '["09:00"]', null, null, last, 1, 0, "America/Los_Angeles", now,
    )!;
    expect(t.getUTCHours()).toBe(16); // 09:00 PDT = 16:00 UTC
  });

  it("Melbourne creator (prod: jordanlinugc/Phrasly) — slots fire at local 9/11/13, not UTC", () => {
    // The real bug: a Melbourne folder with timezone=null read [09,11,13,15,17]
    // as UTC. With tz set, 09:00 AEST (UTC+10 in June) = 23:00 UTC the PRIOR day.
    // now = Jun 1 22:00 UTC = Jun 2 08:00 AEST — just before the 09:00 slot.
    const now = new Date(Date.UTC(2026, 5, 1, 22, 0, 0));
    const last = new Date(Date.UTC(2026, 5, 1, 21, 0, 0));
    const times = scheduleBatch({
      customTimes: '["09:00","11:00","13:00","15:00","17:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: last,
      dailyVideos: 5,
      now,
      count: 2,
      timeZone: "Australia/Melbourne",
    });
    // 09:00 AEST = 23:00 UTC Jun 1; 11:00 AEST = 01:00 UTC Jun 2.
    expect(times.map((t) => t.getUTCHours())).toEqual([23, 1]);
    expect(times.map((t) => t.getUTCDate())).toEqual([1, 2]);
  });

  it("a far-future post does not drag a timezone'd batch forward ('goes long')", () => {
    const now = new Date(Date.UTC(2026, 5, 2, 10, 0, 0)); // 06:00 EDT
    const farFuture = new Date(Date.UTC(2026, 5, 20, 0, 0, 0));
    const t = getNextScheduleTime(
      '["09:00","12:00"]', null, null, farFuture, 2, 0, "America/New_York", now,
    )!;
    expect(t.getUTCHours()).toBe(13); // 09:00 EDT today = 13:00 UTC
    expect(t.getUTCDate()).toBe(2);
  });
});

describe("startOfDayInstant", () => {
  it("returns the folder-tz local midnight as a UTC instant", () => {
    // 2026-06-02 15:00 UTC. In NY (EDT, UTC-4) that's 11:00 → local midnight is
    // 2026-06-02 00:00 EDT = 04:00 UTC.
    const instant = new Date(Date.UTC(2026, 5, 2, 15, 0, 0));
    const sod = startOfDayInstant(instant, "America/New_York");
    expect(sod.getUTCHours()).toBe(4);
    expect(sod.getUTCDate()).toBe(2);
  });

  it("rolls to the correct local day when UTC is already the next day", () => {
    // 2026-06-03 02:00 UTC is still 2026-06-02 22:00 in NY → start of NY day is
    // 2026-06-02 00:00 EDT = 04:00 UTC.
    const instant = new Date(Date.UTC(2026, 5, 3, 2, 0, 0));
    const sod = startOfDayInstant(instant, "America/New_York");
    expect(sod.getUTCDate()).toBe(2);
    expect(sod.getUTCHours()).toBe(4);
  });
});

describe("getNextScheduleTime — interval / default modes", () => {
  it("first post of the day uses the start time when it clears the buffer", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime(null, 180, "09:00", last, 5, 0, null, now)!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(9);
    expect(t.getMinutes()).toBe(0);
  });

  it("subsequent posts land on the startTime + k*interval grid", () => {
    const now = new Date(2026, 5, 2, 9, 1, 0);
    const last = new Date(2026, 5, 2, 9, 0, 0);
    const t = getNextScheduleTime(null, 180, "09:00", last, 5, 1, null, now)!;
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(12);
  });

  it("interval mode IGNORES the dailyVideos cap — a count at/over the cap still fills the next in-day slot", () => {
    // Owner decision 2026-07-16: interval mode is decoupled from dailyVideos.
    // The old code pushed to next-day 09:00 once scheduledTodayCount>=dailyVideos
    // (which, at the default dailyVideos=1, collapsed every interval to a single
    // 09:00 post/day). Now the cap is ignored: the sequence continues at
    // startTime + k*interval within the SAME day (09,12,15,… → first after the
    // 13:00 last-post and the 14:05 buffer is 15:00).
    const now = new Date(2026, 5, 2, 14, 0, 0);
    const last = new Date(2026, 5, 2, 13, 0, 0);
    const t = getNextScheduleTime(null, 180, "09:00", last, 3, 3, null, now)!;
    expect(t.getDate()).toBe(2); // same day, NOT pushed to the 3rd
    expect(t.getHours()).toBe(15);
    expect(t.getMinutes()).toBe(0);
  });

  it("empty / invalid customTimes fall through to interval mode", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime("[]", 180, "09:00", last, 5, 0, null, now)!;
    expect(t.getHours()).toBe(9);
  });

  it("interval start time also honors the folder timezone", () => {
    // First post of day in NY: 09:00 EDT = 13:00 UTC.
    const now = new Date(Date.UTC(2026, 5, 2, 10, 0, 0)); // 06:00 EDT
    const last = new Date(Date.UTC(2026, 5, 1, 20, 0, 0));
    const t = getNextScheduleTime(
      null, 180, "09:00", last, 5, 0, "America/New_York", now,
    )!;
    expect(t.getUTCHours()).toBe(13);
  });
});

describe("resolveEffectiveCustomSlots", () => {
  it("keeps saved slots when count matches dailyVideos", () => {
    expect(
      resolveEffectiveCustomSlots('["10:00","14:00","18:00"]', 3),
    ).toEqual(["10:00", "14:00", "18:00"]);
  });

  it("regenerates spread when dailyVideos exceeds saved slot count", () => {
    expect(resolveEffectiveCustomSlots('["09:00","12:00","18:00"]', 6)).toEqual([
      "09:00",
      "11:00",
      "13:00",
      "15:00",
      "17:00",
      "19:00",
    ]);
  });

  it("schedules six uploads in one day when customTimes was stale at three", () => {
    const now = new Date("2026-06-15T08:00:00.000Z");
    const times = scheduleBatch({
      customTimes: '["09:00","12:00","18:00"]',
      scheduleInterval: null,
      scheduleStartTime: null,
      firstLast: now,
      dailyVideos: 6,
      now,
      count: 6,
      timeZone: "UTC",
    });
    expect(times).toHaveLength(6);
    const dayKeys = new Set(times.map((t) => t.toISOString().slice(0, 10)));
    expect(dayKeys.size).toBe(1);
  });
});
