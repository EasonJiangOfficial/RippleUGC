/**
 * Interval-mode decoupling regression suite (owner decision 2026-07-16).
 *
 * THE BUG (live-user + owner report): "every 4 hours starting 9am" scheduled
 * 9am ONCE A DAY. Root cause — getNextScheduleTime opened the interval branch
 * with the per-day dailyVideos cap gate ABOVE the interval spacing.
 * Campaign.dailyVideos defaults to 1 and the interval UI can't set it, so after
 * the first 09:00 post every later call hit `scheduledTodayCount >= dailyVideos`
 * and rolled to next-day 09:00 — one 09:00 post per day, forever.
 *
 * THE FIX: interval mode is decoupled from dailyVideos. Slots are
 * startTime + k*interval while the slot still lands in the SAME calendar day
 * (folder tz); after the last in-day slot the sequence resets to the NEXT day
 * at startTime — daytime only, never an overnight post. It is monotonic (never
 * at/before lastScheduledAt) and consults occupiedSlotKeys like custom mode.
 *
 * Pure function only. tz=null cases use local Date(...) + local getters so the
 * suite is independent of the runner timezone; tz cases use Date.UTC.
 */
import { describe, it, expect } from "vitest";
import {
  getNextScheduleTime,
  slotKey,
  startOfDayInstant,
  zonedWallTimeToUtc,
} from "@/lib/drive/schedule-time";

// ─── Worker forward-feed mirror ─────────────────────────────────────────────

interface ChainState {
  lastScheduledAt: Date;
  scheduledTodayCount: number;
  occupied: Set<number>;
}

/**
 * Mirror of worker/index.ts trackDriveScheduledTime: advance lastScheduledAt
 * monotonically (max), count posts that land "today", and (optionally) mark the
 * slot minute occupied — exactly what the worker threads across a batch.
 */
function step(
  state: ChainState,
  slot: Date,
  now: Date,
  tz: string | null,
  feedOccupied: boolean,
): ChainState {
  const occupied = feedOccupied
    ? new Set(state.occupied).add(slotKey(slot))
    : state.occupied;
  const inToday =
    startOfDayInstant(slot, tz).getTime() ===
    startOfDayInstant(now, tz).getTime();
  return {
    lastScheduledAt: new Date(
      Math.max(state.lastScheduledAt.getTime(), slot.getTime()),
    ),
    scheduledTodayCount: state.scheduledTodayCount + (inToday ? 1 : 0),
    occupied,
  };
}

interface SeqOpts {
  customTimes?: string | null;
  interval: number | null;
  start: string | null;
  dailyVideos: number;
  tz: string | null;
  now: Date;
  /** Feed occupancy forward across calls (true = worker-faithful). */
  feedOccupied?: boolean;
  initial?: Partial<ChainState>;
}

/** Drive `count` sequential getNextScheduleTime calls, feeding the chain. */
function runSequence(opts: SeqOpts, count: number): Date[] {
  const feedOccupied = opts.feedOccupied ?? true;
  let state: ChainState = {
    lastScheduledAt: opts.initial?.lastScheduledAt ?? opts.now,
    scheduledTodayCount: opts.initial?.scheduledTodayCount ?? 0,
    occupied: opts.initial?.occupied ?? new Set<number>(),
  };
  const out: Date[] = [];
  for (let i = 0; i < count; i++) {
    const slot = getNextScheduleTime(
      opts.customTimes ?? null,
      opts.interval,
      opts.start,
      state.lastScheduledAt,
      opts.dailyVideos,
      state.scheduledTodayCount,
      opts.tz,
      opts.now,
      state.occupied,
    );
    if (!slot) throw new Error(`sequence returned null at call ${i}`);
    out.push(slot);
    state = step(state, slot, opts.now, opts.tz, feedOccupied);
  }
  return out;
}

const localHours = (dates: Date[]): number[] => dates.map((d) => d.getHours());
const localDates = (dates: Date[]): number[] => dates.map((d) => d.getDate());

/** Wall-clock hour (0-23) of an instant in an IANA zone. */
function zoneHour(d: Date, tz: string): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      hour: "2-digit",
    }).format(d),
  );
}

const strictlyIncreasing = (dates: Date[]): boolean =>
  dates.every((d, i) => i === 0 || d.getTime() > dates[i - 1].getTime());

const uniqueMinutes = (dates: Date[]): boolean =>
  new Set(dates.map(slotKey)).size === dates.length;

// ─── 1. THE REPRO ───────────────────────────────────────────────────────────

describe("interval decoupled — THE REPRO (4h/09:00 fills the day, not 09:00 once)", () => {
  it("dailyVideos=1, interval=240, start 09:00 → 09,13,17,21 then next-day 09,13,17,21", () => {
    // Feeds lastScheduledAt + scheduledTodayCount forward like the worker but
    // does NOT feed occupancy — proving the monotonic floor alone produces the
    // correct sequence (the collision guard is exercised separately). Under the
    // OLD code this returned 09:00, then next-day 09:00, +2d 09:00, … (the bug).
    const now = new Date(2026, 6, 20, 8, 0, 0); // 08:00, before the 09:00 start
    const got = runSequence(
      { interval: 240, start: "09:00", dailyVideos: 1, tz: null, now, feedOccupied: false },
      8,
    );
    expect(localHours(got)).toEqual([9, 13, 17, 21, 9, 13, 17, 21]);
    expect(localDates(got)).toEqual([20, 20, 20, 20, 21, 21, 21, 21]);
    expect(strictlyIncreasing(got)).toBe(true);
    expect(uniqueMinutes(got)).toBe(true);
  });

  it("same repro is identical when occupancy IS fed forward (worker-faithful)", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const got = runSequence(
      { interval: 240, start: "09:00", dailyVideos: 1, tz: null, now, feedOccupied: true },
      8,
    );
    expect(localHours(got)).toEqual([9, 13, 17, 21, 9, 13, 17, 21]);
    expect(localDates(got)).toEqual([20, 20, 20, 20, 21, 21, 21, 21]);
    expect(uniqueMinutes(got)).toBe(true);
  });
});

// ─── 2. dailyVideos decoupling ──────────────────────────────────────────────

describe("interval decoupled — dailyVideos is ignored", () => {
  it("dailyVideos=1 and dailyVideos=10 yield IDENTICAL interval schedules", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const base = { interval: 240, start: "09:00", tz: null, now, feedOccupied: false as const };
    const one = runSequence({ ...base, dailyVideos: 1 }, 8);
    const ten = runSequence({ ...base, dailyVideos: 10 }, 8);
    expect(one.map((d) => d.getTime())).toEqual(ten.map((d) => d.getTime()));
    expect(localHours(one)).toEqual([9, 13, 17, 21, 9, 13, 17, 21]);
  });
});

// ─── 3. Day boundary (no overnight wrap) ────────────────────────────────────

describe("interval decoupled — day boundary never wraps overnight", () => {
  it("the 21:00 last in-day slot is followed by NEXT-DAY 09:00, never 01:00 or a same-day repeat", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const got = runSequence(
      { interval: 240, start: "09:00", dailyVideos: 1, tz: null, now, feedOccupied: true },
      5,
    );
    // Slot 4 is 21:00 on day 20; slot 5 must be 09:00 on day 21.
    expect(got[3].getHours()).toBe(21);
    expect(got[3].getDate()).toBe(20);
    expect(got[4].getHours()).toBe(9);
    expect(got[4].getDate()).toBe(21);
    // Never a 01:00 (overnight) slot anywhere.
    expect(localHours(got).some((h) => h === 1)).toBe(false);
  });
});

// ─── 4. Late start ──────────────────────────────────────────────────────────

describe("interval decoupled — a late start yields one slot/day", () => {
  it("start 20:00 interval 240 → 20:00 today, then next-day 20:00, then +2d 20:00", () => {
    const now = new Date(2026, 6, 20, 19, 0, 0); // 19:00, before the 20:00 start
    const got = runSequence(
      { interval: 240, start: "20:00", dailyVideos: 1, tz: null, now, feedOccupied: true },
      3,
    );
    // 20:00 + 240 = 24:00 → out of the day, so exactly ONE slot per day.
    expect(localHours(got)).toEqual([20, 20, 20]);
    expect(localDates(got)).toEqual([20, 21, 22]);
    expect(strictlyIncreasing(got)).toBe(true);
  });
});

// ─── 5. Interval ≥ 24h ──────────────────────────────────────────────────────

describe("interval decoupled — interval ≥ 24h posts every ceil(interval/1440) days", () => {
  it("1800 min → every 2 days at startTime, monotonic", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const got = runSequence(
      { interval: 1800, start: "09:00", dailyVideos: 1, tz: null, now, feedOccupied: true },
      4,
    );
    expect(localHours(got)).toEqual([9, 9, 9, 9]);
    expect(localDates(got)).toEqual([20, 22, 24, 26]); // stride = ceil(1800/1440)=2
    expect(strictlyIncreasing(got)).toBe(true);
    expect(uniqueMinutes(got)).toBe(true);
  });

  it("exactly 1440 min (24h) → daily at startTime", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const got = runSequence(
      { interval: 1440, start: "09:00", dailyVideos: 1, tz: null, now, feedOccupied: true },
      3,
    );
    expect(localHours(got)).toEqual([9, 9, 9]);
    expect(localDates(got)).toEqual([20, 21, 22]);
  });
});

// ─── 6. DST spring-forward + fall-back ──────────────────────────────────────

describe("interval decoupled — DST boundaries stay at wall-clock times, monotonic", () => {
  const NY = "America/New_York";

  it("spring-forward (2026-03-08): slots hold 09/13/17/21 across the EST→EDT jump", () => {
    // now = Mar 7 07:00 EST (UTC-5) = 12:00 UTC — the sequence spans into Mar 8
    // (EDT, UTC-4), where the same wall clock is one UTC hour earlier.
    const now = new Date(Date.UTC(2026, 2, 7, 12, 0, 0));
    const got = runSequence(
      { interval: 240, start: "09:00", dailyVideos: 1, tz: NY, now, feedOccupied: true },
      8,
    );
    expect(got.map((d) => zoneHour(d, NY))).toEqual([9, 13, 17, 21, 9, 13, 17, 21]);
    expect(got.every((d) => !Number.isNaN(d.getTime()))).toBe(true);
    expect(strictlyIncreasing(got)).toBe(true);
    expect(uniqueMinutes(got)).toBe(true);
  });

  it("fall-back (2026-11-01): slots hold 09/13/17/21 across the EDT→EST fold", () => {
    // now = Oct 31 07:00 EDT (UTC-4) = 11:00 UTC — spans into Nov 1 (EST).
    const now = new Date(Date.UTC(2026, 9, 31, 11, 0, 0));
    const got = runSequence(
      { interval: 240, start: "09:00", dailyVideos: 1, tz: NY, now, feedOccupied: true },
      8,
    );
    expect(got.map((d) => zoneHour(d, NY))).toEqual([9, 13, 17, 21, 9, 13, 17, 21]);
    expect(got.every((d) => !Number.isNaN(d.getTime()))).toBe(true);
    expect(strictlyIncreasing(got)).toBe(true);
    expect(uniqueMinutes(got)).toBe(true);
  });
});

// ─── 7. Collision guard (occupiedSlotKeys) ──────────────────────────────────

describe("interval decoupled — an occupied slot advances to the next free one", () => {
  it("occupied 13:00 → the Drive slot advances to 17:00 (never a duplicate)", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const occupied = new Set<number>([
      slotKey(new Date(2026, 6, 20, 9, 0, 0)),
      slotKey(new Date(2026, 6, 20, 13, 0, 0)),
    ]);
    const t = getNextScheduleTime(
      null, 240, "09:00", now /* last */, 1, 0, null, now, occupied,
    )!;
    expect(t.getDate()).toBe(20);
    expect(t.getHours()).toBe(17);
    expect(occupied.has(slotKey(t))).toBe(false); // returned a FREE slot
  });

  it("when the whole day's slots are occupied, it rolls to NEXT-DAY 09:00", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const occupied = new Set<number>(
      [9, 13, 17, 21].map((h) => slotKey(new Date(2026, 6, 20, h, 0, 0))),
    );
    const t = getNextScheduleTime(
      null, 240, "09:00", now /* last */, 1, 0, null, now, occupied,
    )!;
    expect(t.getDate()).toBe(21);
    expect(t.getHours()).toBe(9);
  });
});

// ─── 8. Malformed startTime ─────────────────────────────────────────────────

describe("interval decoupled — malformed startTime falls back to the 09:00 grid", () => {
  it("a NaN start time ('garbage') materializes the 09:00 grid, never Invalid Date", () => {
    const now = new Date(2026, 6, 20, 6, 0, 0);
    const last = new Date(2026, 6, 19, 17, 0, 0);
    const t = getNextScheduleTime(null, 240, "garbage", last, 1, 0, null, now)!;
    expect(Number.isNaN(t.getTime())).toBe(false);
    expect(t.getDate()).toBe(20);
    expect(t.getHours()).toBe(9);
    expect(t.getMinutes()).toBe(0);
  });
});

// ─── 9. Far-future lastScheduledAt (dense-branch anchor regression) ──────────
//
// THE BUG (codex P1, confirmed): the dense-cadence branch (interval < 24h)
// anchored its bounded 366-day scan at calendarDate(now) while the sparse branch
// (interval ≥ 24h) correctly anchored at calendarDate(lastScheduledAt). When
// lastScheduledAt > now + 366 days (a manual far-future post, or accumulation),
// EVERY dense candidate over the next 366 days failed the monotonic floor
// (candidate <= lastMs), the scan fell through to null, and the worker — which
// had already written the Video row + driveFileId dedup marker — PERMANENTLY
// stranded the file (the next poll's importedSet excludes it). THE FIX anchors
// the dense scan at the LATER of calendarDate(now) and calendarDate(last),
// mirroring the sparse branch. These tests fail (return null / wrong slot) if
// the anchor is reverted to calendarDate(now) — that is the mutation-smoke gate.

describe("interval decoupled — far-future lastScheduledAt never strands (dense)", () => {
  /** Local calendar day exactly `days` after `base` (DST-safe: extract Y/M/D of
   *  the ms-advanced instant, discard its wall-clock time). */
  function futureDay(base: Date, days: number): { y: number; mo: number; d: number } {
    const f = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
    return { y: f.getFullYear(), mo: f.getMonth(), d: f.getDate() };
  }

  it("REGRESSION: last = now + 400d (dense 240/09:00) → first slot strictly AFTER last, NOT null", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0); // Jul 20 2026 08:00 local
    const fd = futureDay(now, 400); // ≈ Aug 24 2027
    const last = new Date(fd.y, fd.mo, fd.d, 8, 0, 0); // far-future 08:00
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, null, now);
    // Under the OLD anchor (calendarDate(now)) this returned null → strand.
    expect(t).not.toBeNull();
    const got = t!;
    // Anchor = last's day; 09:00 > 08:00 clears the floor → last-day 09:00.
    const expected = new Date(fd.y, fd.mo, fd.d, 9, 0, 0);
    expect(got.getTime()).toBe(expected.getTime());
    expect(got.getHours()).toBe(9);
    expect(got.getMinutes()).toBe(0);
    expect(got.getFullYear()).toBe(fd.y);
    expect(got.getMonth()).toBe(fd.mo);
    expect(got.getDate()).toBe(fd.d);
    // Strictly after the far-future floor.
    expect(got.getTime()).toBeGreaterThan(last.getTime());
  });

  it("REGRESSION (tz): last = far-future NY 08:00 → NY-09:00 same day, correct wall clock", () => {
    const NY = "America/New_York";
    // now = Jul 20 2026 09:00 EDT (13:00 UTC).
    const now = new Date(Date.UTC(2026, 6, 20, 13, 0, 0));
    // last = Aug 24 2027 08:00 NY (~400 days out, well past the 366 cap).
    const last = zonedWallTimeToUtc({ year: 2027, month: 8, day: 24 }, 8, 0, NY);
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, NY, now);
    expect(t).not.toBeNull();
    const got = t!;
    expect(zoneHour(got, NY)).toBe(9); // wall-clock 09:00 in the campaign tz
    const expected = zonedWallTimeToUtc({ year: 2027, month: 8, day: 24 }, 9, 0, NY);
    expect(got.getTime()).toBe(expected.getTime());
    expect(got.getTime()).toBeGreaterThan(last.getTime());
  });

  it("last exactly ON a far-future slot boundary (13:00) → next slot 17:00, no equality leak", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const fd = futureDay(now, 400);
    const last = new Date(fd.y, fd.mo, fd.d, 13, 0, 0); // exactly the 13:00 slot
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    const got = t!;
    // 13:00 == lastMs is excluded by `<= lastMs`; the 17:00 slot is the winner.
    const expected = new Date(fd.y, fd.mo, fd.d, 17, 0, 0);
    expect(got.getTime()).toBe(expected.getTime());
    expect(got.getHours()).toBe(17);
    expect(got.getTime()).toBeGreaterThan(last.getTime());
  });

  it("far-future last LATER than the last in-day slot (23:30) → NEXT-DAY 09:00 startTime", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const fd = futureDay(now, 400);
    const last = new Date(fd.y, fd.mo, fd.d, 23, 30, 0); // after 21:00, the last slot
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    const got = t!;
    // All of last's in-day slots (09,13,17,21) are <= 23:30 → roll to next day.
    const nextDay = new Date(fd.y, fd.mo, fd.d + 1, 9, 0, 0); // JS normalizes overflow
    expect(got.getTime()).toBe(nextDay.getTime());
    expect(got.getHours()).toBe(9);
    expect(got.getTime()).toBeGreaterThan(last.getTime());
  });

  it("NEAR the cap: last = now + 365d → still resolves (no off-by-one at 366)", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const fd = futureDay(now, 365);
    const last = new Date(fd.y, fd.mo, fd.d, 20, 0, 0); // 20:00 → 21:00 slot qualifies same day
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    const got = t!;
    const expected = new Date(fd.y, fd.mo, fd.d, 21, 0, 0);
    expect(got.getTime()).toBe(expected.getTime());
    expect(got.getHours()).toBe(21);
  });

  it("AT the old cap boundary: last = now + 366d → resolves under the new anchor", () => {
    // With the OLD calendarDate(now) anchor, last's day sits at dayOffset 366,
    // which the `dayOffset < 366` loop never reaches → null (off-by-one strand).
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const fd = futureDay(now, 366);
    const last = new Date(fd.y, fd.mo, fd.d, 8, 0, 0);
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    const got = t!;
    const expected = new Date(fd.y, fd.mo, fd.d, 9, 0, 0);
    expect(got.getTime()).toBe(expected.getTime());
  });

  it("NEGATIVE: last in the PAST + today-slots occupied → TODAY's next free slot (anchor keeps present)", () => {
    // Guards against the anchor accidentally jumping to last's day: when last is
    // in the past, the LATER-of must be TODAY so present-day free slots aren't
    // skipped, while occupied today-slots still advance to the next free one.
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const last = new Date(2026, 6, 19, 17, 0, 0); // yesterday 17:00 (past)
    const occupied = new Set<number>([
      slotKey(new Date(2026, 6, 20, 9, 0, 0)),
      slotKey(new Date(2026, 6, 20, 13, 0, 0)),
    ]);
    const t = getNextScheduleTime(null, 240, "09:00", last, 1, 0, null, now, occupied);
    expect(t).not.toBeNull();
    const got = t!;
    expect(got.getDate()).toBe(20); // TODAY, not yesterday's day
    expect(got.getHours()).toBe(17); // 09/13 occupied → 17:00 is the next free
    expect(occupied.has(slotKey(got))).toBe(false);
  });
});

// ─── 10. Sparse-branch parity (interval ≥ 24h was never affected) ────────────

describe("interval decoupled — sparse branch (≥ 24h) already handles far-future", () => {
  it("last = far-future day at 09:00 (== startTime) → NEXT stride day 09:00 (strict > floor)", () => {
    const now = new Date(2026, 6, 20, 8, 0, 0);
    const f = new Date(now.getTime() + 400 * 24 * 60 * 60 * 1000);
    const last = new Date(f.getFullYear(), f.getMonth(), f.getDate(), 9, 0, 0);
    const t = getNextScheduleTime(null, 1440, "09:00", last, 1, 0, null, now);
    expect(t).not.toBeNull();
    const got = t!;
    // day0 candidate == last (09:00) fails the strict `> lastMs`; +1 stride wins.
    const expected = new Date(
      f.getFullYear(),
      f.getMonth(),
      f.getDate() + 1,
      9,
      0,
      0,
    );
    expect(got.getTime()).toBe(expected.getTime());
    expect(got.getHours()).toBe(9);
    expect(got.getTime()).toBeGreaterThan(last.getTime());
  });
});
