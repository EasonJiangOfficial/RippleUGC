/**
 * Adversarial edge-case coverage for the Drive schedule-time math.
 *
 * Complements lib/drive/__tests__/schedule-time.test.ts. Focus here:
 *   - DST spring-forward GAP and fall-back FOLD resolution
 *   - midnight / month / year rollover in custom-slot allocation
 *   - malformed customTimes range values (regex passes "99:99")
 *   - malformed scheduleStartTime (NaN propagation) — guarded to the 09:00
 *     grid so interval mode never persists an Invalid Date
 *   - empty / falsy interval, dailyVideos boundaries (0, negative)
 *   - all-occupied custom slots exhausting the 366-day backstop
 *
 * Pure functions only — no DB / Redis / fetch. Legacy (timeZone=null) cases
 * use local Date(...) + local getters; timezone cases use Date.UTC + UTC
 * getters, so the suite is independent of the runner's timezone.
 */
import { describe, it, expect } from "vitest";
import {
  getNextScheduleTime,
  parseCustomTimes,
  startOfDayInstant,
  slotKey,
  zonedWallTimeToUtc,
} from "@/lib/drive/schedule-time";

const minuteKey = (d: Date): number => Math.floor(d.getTime() / 60000);

describe("parseCustomTimes — adversarial input", () => {
  it("does NOT deduplicate identical slots (caller must tolerate repeats)", () => {
    // The slot allocator counts each entry toward the per-day cap, so a
    // duplicated slot effectively shrinks the day's usable capacity.
    expect(parseCustomTimes('["09:00","09:00","12:00"]')).toEqual([
      "09:00",
      "09:00",
      "12:00",
    ]);
  });

  it("keeps out-of-range HH:MM values (regex only checks two digits each)", () => {
    // Documents that range validation is NOT performed here. "99:99" and
    // "25:61" satisfy /^\d{2}:\d{2}$/ and survive parsing.
    expect(parseCustomTimes('["25:61","99:99","09:00"]')).toEqual([
      "09:00",
      "25:61",
      "99:99",
    ]);
  });

  it("drops single-digit hours and over-long components", () => {
    expect(parseCustomTimes('["9:00","009:00","09:000","09:5"]')).toEqual([]);
  });

  it("drops non-string array members but keeps valid siblings", () => {
    expect(parseCustomTimes('["09:00",900,null,true,"12:00"]')).toEqual([
      "09:00",
      "12:00",
    ]);
  });

  it("treats a JSON array-of-arrays / nested junk as no valid slots", () => {
    expect(parseCustomTimes('[["09:00"]]')).toEqual([]);
    expect(parseCustomTimes('[{"t":"09:00"}]')).toEqual([]);
  });

  it("returns [] for a bare number, string, or boolean JSON (non-array)", () => {
    expect(parseCustomTimes("5")).toEqual([]);
    expect(parseCustomTimes('"09:00"')).toEqual([]);
    expect(parseCustomTimes("true")).toEqual([]);
    expect(parseCustomTimes("null")).toEqual([]);
  });

  it("sorts lexicographically, which equals chronological for zero-padded HH:MM", () => {
    expect(parseCustomTimes('["23:59","00:00","12:30","08:05"]')).toEqual([
      "00:00",
      "08:05",
      "12:30",
      "23:59",
    ]);
  });
});

describe("zonedWallTimeToUtc — DST boundaries", () => {
  // US spring forward 2026: Mar 8, clocks jump 02:00 EST -> 03:00 EDT.
  it("resolves a nonexistent spring-forward wall time deterministically (within the hour)", () => {
    // 02:30 on Mar 8 in New York does not exist. The two-pass picks a
    // deterministic instant; mapped back to NY it lands on 01:30 (pre-gap).
    const t = zonedWallTimeToUtc({ year: 2026, month: 3, day: 8 }, 2, 30, "America/New_York");
    expect(t.getUTCHours()).toBe(6);
    expect(t.getUTCMinutes()).toBe(30);
    const back = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(t);
    const hh = back.find((p) => p.type === "hour")?.value;
    const mm = back.find((p) => p.type === "minute")?.value;
    expect(`${hh}:${mm}`).toBe("01:30");
  });

  it("resolves an ambiguous fall-back wall time to the first (EDT) occurrence", () => {
    // US fall back 2026: Nov 1, 02:00 EDT -> 01:00 EST. 01:30 occurs twice.
    // The first pass uses the EDT offset (UTC-4): 01:30 -> 05:30 UTC.
    const t = zonedWallTimeToUtc({ year: 2026, month: 11, day: 1 }, 1, 30, "America/New_York");
    expect(t.getUTCHours()).toBe(5);
    expect(t.getUTCMinutes()).toBe(30);
  });

  it("maps a slot the day BEFORE a spring-forward to standard offset", () => {
    // Mar 7 09:00 EST (UTC-5) = 14:00 UTC; Mar 8 09:00 EDT (UTC-4) = 13:00 UTC.
    const est = zonedWallTimeToUtc({ year: 2026, month: 3, day: 7 }, 9, 0, "America/New_York");
    const edt = zonedWallTimeToUtc({ year: 2026, month: 3, day: 8 }, 9, 0, "America/New_York");
    expect(est.getUTCHours()).toBe(14);
    expect(edt.getUTCHours()).toBe(13);
  });
});

describe("getNextScheduleTime — custom slots fire at the correct local hour across a DST day", () => {
  it("9 AM stays 9 AM local across the spring-forward day (NY)", () => {
    // now = Mar 8 06:00 UTC = 01:00 EST, before the 09:00 slot.
    const now = new Date(Date.UTC(2026, 2, 8, 6, 0, 0));
    const last = new Date(Date.UTC(2026, 2, 8, 5, 0, 0));
    const t = getNextScheduleTime(
      '["09:00","11:00"]', null, null, last, 2, 0, "America/New_York", now,
    )!;
    // 09:00 EDT = 13:00 UTC (post-spring-forward offset).
    expect(t.getUTCHours()).toBe(13);
    expect(t.getUTCDate()).toBe(8);
  });

  it("two consecutive slots stay 2h apart in WALL time even though the day is 23h long", () => {
    // Across the spring-forward, 09:00 and 11:00 EDT are exactly 2 wall hours
    // apart (13:00 and 15:00 UTC) — the gap is before 09:00 so it does not
    // distort the inter-slot spacing.
    const now = new Date(Date.UTC(2026, 2, 8, 6, 0, 0));
    const last = new Date(Date.UTC(2026, 2, 8, 5, 0, 0));
    const a = getNextScheduleTime('["09:00","11:00"]', null, null, last, 2, 0, "America/New_York", now)!;
    const occupied = new Set<number>([minuteKey(a)]);
    const b = getNextScheduleTime('["09:00","11:00"]', null, null, last, 2, 0, "America/New_York", now, occupied)!;
    expect(b.getUTCHours()).toBe(15);
    expect(b.getTime() - a.getTime()).toBe(2 * 60 * 60 * 1000);
  });
});

describe("getNextScheduleTime — custom slots: rollover boundaries", () => {
  it("rolls midnight when every slot today is already past (legacy)", () => {
    const now = new Date(2026, 5, 2, 23, 0, 0);
    const last = new Date(2026, 5, 2, 22, 0, 0);
    const t = getNextScheduleTime('["09:00","12:00"]', null, null, last, 2, 0, null, now)!;
    expect(t.getDate()).toBe(3);
    expect(t.getHours()).toBe(9);
  });

  it("rolls across a month boundary (Jun 30 -> Jul 1)", () => {
    const now = new Date(2026, 5, 30, 23, 0, 0);
    const last = new Date(2026, 5, 30, 22, 0, 0);
    const t = getNextScheduleTime('["09:00"]', null, null, last, 1, 0, null, now)!;
    expect(t.getMonth() + 1).toBe(7);
    expect(t.getDate()).toBe(1);
    expect(t.getHours()).toBe(9);
  });

  it("rolls across a year boundary (Dec 31 -> Jan 1)", () => {
    const now = new Date(2026, 11, 31, 23, 30, 0);
    const last = new Date(2026, 11, 31, 22, 0, 0);
    const t = getNextScheduleTime('["09:00"]', null, null, last, 1, 0, null, now)!;
    expect(t.getFullYear()).toBe(2027);
    expect(t.getMonth() + 1).toBe(1);
    expect(t.getDate()).toBe(1);
  });

  it("rolls a UTC-late timezone'd slot onto the correct LOCAL next day", () => {
    // Melbourne (UTC+10 in June). now = Jun 2 12:00 UTC = Jun 2 22:00 AEST,
    // after the 09:00 AEST slot -> next AEST day's 09:00 = Jun 2 23:00 UTC
    // (Jun 3 09:00 AEST). Confirms calendar walk is in the folder tz, not UTC.
    const now = new Date(Date.UTC(2026, 5, 2, 12, 0, 0));
    const last = new Date(Date.UTC(2026, 5, 2, 11, 0, 0));
    const t = getNextScheduleTime('["09:00"]', null, null, last, 1, 0, "Australia/Melbourne", now)!;
    expect(t.getUTCHours()).toBe(23);
    expect(t.getUTCDate()).toBe(2); // 23:00 UTC Jun 2 == 09:00 AEST Jun 3
  });
});

describe("getNextScheduleTime — custom slots: dailyVideos cap boundaries", () => {
  it("dailyVideos=0 still allows exactly 1 slot/day (cap clamps to min 1)", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const times: Date[] = [];
    const occupied = new Set<number>();
    for (let i = 0; i < 3; i++) {
      const t = getNextScheduleTime('["09:00","12:00","16:00"]', null, null, last, 0, 0, null, now, occupied)!;
      times.push(t);
      occupied.add(minuteKey(t));
    }
    // 1/day cap -> earliest slot each day: Jun 2 09:00, Jun 3 09:00, Jun 4 09:00.
    expect(times.map((t) => t.getHours())).toEqual([9, 9, 9]);
    expect(times.map((t) => t.getDate())).toEqual([2, 3, 4]);
  });

  it("negative dailyVideos is clamped to 1/day (no crash, no 0/negative cap)", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const t = getNextScheduleTime('["09:00","12:00"]', null, null, last, -5, 0, null, now)!;
    expect(t.getHours()).toBe(9);
    // second video rolls to next day under the 1/day clamp
    const t2 = getNextScheduleTime(
      '["09:00","12:00"]', null, null, last, -5, 0, null, now,
      new Set([minuteKey(t)]),
    )!;
    expect(t2.getDate()).toBe(3);
    expect(t2.getHours()).toBe(9);
  });

  it("dailyVideos larger than the slot list regenerates the even spread (stale-slots contract, PR #659)", () => {
    // resolveEffectiveCustomSlots treats a saved slot list SHORTER than
    // dailyVideos as stale config and regenerates buildEvenSpreadCustomTimes
    // (dailyVideos) — pinned in schedule-time.test.ts "regenerates spread…".
    // dailyVideos=4 over the 09-21 window -> step 3h -> 09,12,15,18; the day
    // fills all 4, then the 5th allocation rolls to the next day's 09:00.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const times: Date[] = [];
    const occupied = new Set<number>();
    for (let i = 0; i < 5; i++) {
      const t = getNextScheduleTime('["09:00","12:00"]', null, null, last, 4, 0, null, now, occupied)!;
      times.push(t);
      occupied.add(minuteKey(t));
    }
    expect(times.map((t) => t.getHours())).toEqual([9, 12, 15, 18, 9]);
    expect(times.map((t) => t.getDate())).toEqual([2, 2, 2, 2, 3]);
  });
});

describe("getNextScheduleTime — custom slots: occupancy exhaustion backstop", () => {
  it("returns null when every slot for the whole 366-day window is occupied", () => {
    // Seed the occupied set with the single 09:00 slot for 366 consecutive days
    // starting today, so the allocator can never find an open slot and the
    // backstop loop returns null instead of looping forever.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const occupied = new Set<number>();
    for (let d = 0; d < 366; d++) {
      // Build "09:00 local" on each successive calendar day via local Date.
      const day = new Date(2026, 5, 2 + d, 9, 0, 0);
      occupied.add(minuteKey(day));
    }
    const t = getNextScheduleTime('["09:00"]', null, null, last, 1, 0, null, now, occupied);
    expect(t).toBeNull();
  });

  it("finds the one open day when 364 of 366 days are occupied", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const occupied = new Set<number>();
    for (let d = 0; d < 366; d++) {
      if (d === 5) continue; // leave Jun 7 open
      occupied.add(minuteKey(new Date(2026, 5, 2 + d, 9, 0, 0)));
    }
    const t = getNextScheduleTime('["09:00"]', null, null, last, 1, 0, null, now, occupied)!;
    expect(t.getDate()).toBe(7);
    expect(t.getHours()).toBe(9);
  });
});

describe("getNextScheduleTime — interval / fallback boundaries", () => {
  it("scheduleInterval=0 is falsy -> uses the 30-minute fallback off lastScheduledAt", () => {
    const now = new Date(2026, 5, 2, 9, 1, 0);
    const last = new Date(2026, 5, 2, 12, 0, 0);
    const t = getNextScheduleTime(null, 0, "09:00", last, 5, 1, null, now)!;
    expect(t.getHours()).toBe(12);
    expect(t.getMinutes()).toBe(30);
  });

  it("scheduleInterval=null with sub-cap count uses the 30-minute fallback", () => {
    const now = new Date(2026, 5, 2, 9, 1, 0);
    const last = new Date(2026, 5, 2, 10, 0, 0);
    const t = getNextScheduleTime(null, null, "09:00", last, 5, 1, null, now)!;
    expect(t.getHours()).toBe(10);
    expect(t.getMinutes()).toBe(30);
  });

  it("interval first-post path with a malformed start time falls back to the 09:00 default", () => {
    // A malformed scheduleStartTime ("garbage" → NaN) is guarded to the 09:00
    // default, so the first-post branch materializes today at 09:00 (which is
    // after now+5m here), never an Invalid Date.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime(null, 180, "garbage", last, 5, 0, null, now)!;
    expect(Number.isNaN(t.getTime())).toBe(false);
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(9);
    expect(t.getMinutes()).toBe(0);
  });

  it("interval mode is SAFE against a malformed start time (NaN → 09:00 grid, never an Invalid Date)", () => {
    // A malformed/legacy scheduleStartTime ("bad" → NaN) is guarded to the
    // 09:00 default, so the decoupled interval sequence materializes on the
    // 09:00 grid (09,12,15,…) — never an Invalid Date the worker would persist
    // as an unschedulable post. dailyVideos/scheduledTodayCount are ignored
    // (interval mode is decoupled, owner 2026-07-16). First slot after the
    // 13:00 last-post and the 14:05 buffer is 15:00, same day.
    const now = new Date(2026, 5, 2, 14, 0, 0);
    const last = new Date(2026, 5, 2, 13, 0, 0);
    const t = getNextScheduleTime(null, 180, "bad", last, 3, 3, null, now)!;
    expect(Number.isNaN(t.getTime())).toBe(false);
    expect(t.getFullYear()).toBe(2026);
    expect(t.getMonth()).toBe(5);
    expect(t.getDate()).toBe(2);
    expect(t.getHours()).toBe(15);
    expect(t.getMinutes()).toBe(0);
  });

  it("interval mode with a malformed start rolls to the NEXT day on the 09:00 grid when today is exhausted", () => {
    // Same malformed-start guard, but now late enough that every in-day
    // 09:00-grid slot is in the past → the sequence resets to the next day at
    // the 09:00 fallback, still a valid (non-NaN) instant.
    const now = new Date(2026, 5, 2, 23, 30, 0);
    const last = new Date(2026, 5, 2, 21, 0, 0);
    const t = getNextScheduleTime(null, 180, "bad", last, 3, 3, null, now)!;
    expect(Number.isNaN(t.getTime())).toBe(false);
    expect(t.getFullYear()).toBe(2026);
    expect(t.getMonth()).toBe(5);
    expect(t.getDate()).toBe(3); // next day
    expect(t.getHours()).toBe(9);
    expect(t.getMinutes()).toBe(0);
  });

  it("custom '99:99' slot overflows into a LATER calendar day (range not validated)", () => {
    // "99:99" passes parseCustomTimes; materialize via local Date(...,99,99)
    // overflows ~4 days + 1h39m forward. Documents that out-of-range slots are
    // silently accepted and mis-placed rather than rejected.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 5, 0, 0);
    const t = getNextScheduleTime('["99:99"]', null, null, last, 1, 0, null, now)!;
    expect(Number.isNaN(t.getTime())).toBe(false);
    // 99h from midnight Jun 2 = Jun 6 03:00, +99min = Jun 6 04:39 local.
    expect(t.getDate()).toBe(6);
    expect(t.getHours()).toBe(4);
    expect(t.getMinutes()).toBe(39);
  });

  // ── Out-of-RANGE (not just NaN) start time — regression for the dense-loop
  //    stranding defect. The zod schema `/^\d{2}:\d{2}$/` accepts "24:00" /
  //    "26:30" (digit shape only), which set startMinOfDay ≥ 1440 so the dense
  //    loop `mins < 24*60` never ran → getNextScheduleTime returned null and
  //    the worker stranded the already-imported file. Fixed by range-checking
  //    the start via parseHm and falling back to the 09:00 default.
  it("dense interval with hour ≥ 24 ('24:00') falls back to the 09:00 grid, never null", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime(null, 180, "24:00", last, 1, 0, null, now);
    expect(t).not.toBeNull(); // pre-fix: null (dense loop never executed)
    expect(Number.isNaN(t!.getTime())).toBe(false);
    expect(t!.getDate()).toBe(2);
    expect(t!.getHours()).toBe(9);
    expect(t!.getMinutes()).toBe(0);
  });

  it("dense interval with an even larger hour ('26:30') also falls back to 09:00, never null", () => {
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime(null, 240, "26:30", last, 1, 0, null, now);
    expect(t).not.toBeNull(); // pre-fix: null
    expect(Number.isNaN(t!.getTime())).toBe(false);
    expect(t!.getDate()).toBe(2);
    expect(t!.getHours()).toBe(9);
    expect(t!.getMinutes()).toBe(0);
  });

  it("dense interval with out-of-range MINUTE ('12:99') falls back to 09:00 (was silently mis-placed to 13:39)", () => {
    // Pre-fix the minute overflow was absorbed by the mins arithmetic and the
    // post landed at 13:39; the range-check now rejects it and uses 09:00.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 1, 17, 0, 0);
    const t = getNextScheduleTime(null, 180, "12:99", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    expect(t!.getDate()).toBe(2);
    expect(t!.getHours()).toBe(9); // pre-fix: 13
    expect(t!.getMinutes()).toBe(0); // pre-fix: 39
  });

  it("sparse interval (≥ 24h) with '24:00' schedules a DAYTIME 09:00 slot, not overnight midnight", () => {
    // Pre-fix materialize(cal, 24, 0) rolled to the NEXT day's 00:00 (an
    // overnight post the PR's daytime-only intent forbids); now it is 09:00
    // on the anchor day.
    const now = new Date(2026, 5, 2, 6, 0, 0);
    const last = new Date(2026, 5, 2, 8, 0, 0);
    const t = getNextScheduleTime(null, 1440, "24:00", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    expect(Number.isNaN(t!.getTime())).toBe(false);
    expect(t!.getDate()).toBe(2); // pre-fix: 3 (rolled overnight)
    expect(t!.getHours()).toBe(9); // pre-fix: 0 (midnight)
    expect(t!.getMinutes()).toBe(0);
  });
});

describe("slotKey / startOfDayInstant — boundaries", () => {
  it("slotKey floors to the minute (drops seconds/millis)", () => {
    expect(slotKey(new Date(60_000))).toBe(1);
    expect(slotKey(new Date(60_000 + 59_999))).toBe(1);
    expect(slotKey(new Date(120_000))).toBe(2);
    expect(slotKey(new Date(0))).toBe(0);
  });

  it("slotKey floors negative (pre-epoch) instants toward -Infinity", () => {
    // Math.floor(-0.5) = -1, so an instant 30s before epoch keys to -1.
    expect(slotKey(new Date(-30_000))).toBe(-1);
  });

  it("two instants in the same wall-clock minute collide (same key) — the dedupe invariant", () => {
    const a = new Date(2026, 5, 2, 9, 0, 12, 500);
    const b = new Date(2026, 5, 2, 9, 0, 47, 999);
    expect(slotKey(a)).toBe(slotKey(b));
  });

  it("startOfDayInstant (legacy null tz) returns local midnight of that day", () => {
    const sod = startOfDayInstant(new Date(2026, 5, 2, 15, 30, 45, 123), null);
    expect(sod.getHours()).toBe(0);
    expect(sod.getMinutes()).toBe(0);
    expect(sod.getSeconds()).toBe(0);
    expect(sod.getMilliseconds()).toBe(0);
    expect(sod.getDate()).toBe(2);
  });

  it("startOfDayInstant across a UTC day flip stays on the folder-tz day", () => {
    // 2026-11-01 04:30 UTC is still 2026-10-31 in Los Angeles (PDT, UTC-7 ->
    // 21:30 prev day). Start of the LA day is Oct 31 00:00 PDT = Oct 31 07:00 UTC.
    const sod = startOfDayInstant(new Date(Date.UTC(2026, 10, 1, 4, 30, 0)), "America/Los_Angeles");
    expect(sod.getUTCDate()).toBe(31);
    expect(sod.getUTCMonth() + 1).toBe(10);
    expect(sod.getUTCHours()).toBe(7);
  });
});
