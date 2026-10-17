/**
 * ⛳ THE TWO THINGS THE DRIVE SLOT ALLOCATOR DID NOT KNOW (owner, 2026-08-31).
 *
 *   *"Obviously make sure that it allows for the 3-hour rule for Boosted
 *   posting"* and *"also the hour time frames every day"*.
 *
 * ═══ 1. THE 3-HOUR FLOOR HAD NOT REACHED DRIVE ════════════════════════════
 * `lib/scheduling/lead-time.ts` owns the boosted minimum and five files import
 * it — both `/api/posts` doors, the batch door and both compose surfaces. NONE
 * of them is Drive or the worker. Drive had its own literal instead
 * (`const minBufferMs = 5 * 60 * 1000`), so a boosted auto-import could be
 * handed to the partner ten minutes before it was due. That does not fail
 * loudly: it arrives too late for a human to act on and nobody is told.
 *
 * ⚠️ THESE TESTS IMPORT THE CONSTANT, THEY DO NOT RESTATE IT. A test that
 * hard-codes "3 hours" is a mirror, and a mirror cannot catch drift in the
 * thing it mirrors — the exact reason `lead-time.ts` exists at all.
 *
 * ═══ 2. THE WINDOW MUST BIND THE ALLOCATOR, NOT JUST THE SEED ═════════════
 * 09:00-21:00 was two literals used once to lay out an initial slot list.
 * Interval mode never saw them at all, because it generates its slots at
 * schedule time rather than reading the saved list.
 *
 * ⚠️ AND IT MUST NEVER STRAND A FILE. By the time a slot is asked for, the
 * import has already written its Video row and its dedup marker, so returning
 * null loses the video permanently. A window that would admit nothing is
 * therefore advisory, and the last two cases pin that.
 */
import { describe, it, expect } from "vitest";
import { getNextScheduleTime } from "@/lib/drive/schedule-time";
import { BOOSTED_MIN_LEAD_MS, HELD_BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";

const TZ = "UTC";
/** A Sunday, 08:00 UTC — before the default window opens. */
const NOW = new Date("2026-09-06T08:00:00.000Z");
const ALL_DAY = { windowStartHour: 0, windowEndHour: 23 };

describe("getNextScheduleTime — the boosted lead time", () => {
  it("normal rail keeps its short publish buffer: 09:00 today still qualifies", () => {
    const t = getNextScheduleTime(
      '["09:00","12:00","18:00"]',
      null,
      null,
      NOW,
      3,
      0,
      TZ,
      NOW,
      new Set(),
      { boosted: false },
    )!;
    expect(t.toISOString()).toBe("2026-09-06T09:00:00.000Z");
  });

  it("boosted rail skips every slot inside the partner lead time", () => {
    const t = getNextScheduleTime(
      '["09:00","12:00","18:00"]',
      null,
      null,
      NOW,
      3,
      0,
      TZ,
      NOW,
      new Set(),
      { boosted: true },
    )!;
    // 09:00 is one hour away and 12:00 is four, so 12:00 is the first that can
    // actually be serviced. Derived from the shared constant, not restated.
    expect(t.getTime() - NOW.getTime()).toBeGreaterThanOrEqual(
      BOOSTED_MIN_LEAD_MS,
    );
    expect(t.toISOString()).toBe("2026-09-06T12:00:00.000Z");
  });

  // Ruling 2026-10-17: a Drive import HELD by a brand gate needs the 4-hour
  // held floor, so its approval window is open. Nobody is there to read a
  // refusal, so the slot moves instead.
  it("a held boosted import skips slots inside the held floor (4h10); unheld keeps 3h", () => {
    const args = ['["09:00","11:30","12:00","18:00"]', null, null, NOW, 4, 0, TZ, NOW, new Set<number>()] as const;
    const held = getNextScheduleTime(...args, { boosted: true, held: true })!;
    expect(held.getTime() - NOW.getTime()).toBeGreaterThanOrEqual(HELD_BOOSTED_MIN_LEAD_MS);
    // 12:00 is exactly 4h after NOW: inside the 10-minute margin, so skipped.
    expect(held.toISOString()).toBe("2026-09-06T18:00:00.000Z");
    const unheld = getNextScheduleTime(...args, { boosted: true, held: false })!;
    expect(unheld.toISOString()).toBe("2026-09-06T11:30:00.000Z");
    // held on the normal rail is the short buffer, as before.
    expect(getNextScheduleTime(...args, { boosted: false, held: true })!.toISOString()).toBe("2026-09-06T09:00:00.000Z");
  });

  it("interval mode honours the same floor", () => {
    const t = getNextScheduleTime(
      null,
      120, // every 2 hours from 08:00 → 08:00, 10:00, 12:00, …
      "08:00",
      NOW,
      1,
      0,
      TZ,
      NOW,
      new Set(),
      { boosted: true, ...ALL_DAY },
    )!;
    expect(t.getTime() - NOW.getTime()).toBeGreaterThanOrEqual(
      BOOSTED_MIN_LEAD_MS,
    );
  });

  it("omitting the options bag behaves exactly as before — no silent 3h on normal", () => {
    // ~40 existing call sites pass nine positional arguments and nothing else.
    const withOptions = getNextScheduleTime(
      '["09:00"]', null, null, NOW, 1, 0, TZ, NOW, new Set(), {},
    );
    const without = getNextScheduleTime(
      '["09:00"]', null, null, NOW, 1, 0, TZ, NOW, new Set(),
    );
    expect(without?.toISOString()).toBe(withOptions?.toISOString());
    expect(without?.toISOString()).toBe("2026-09-06T09:00:00.000Z");
  });
});

describe("getNextScheduleTime — the daily posting window", () => {
  it("custom mode drops slots outside the window", () => {
    const t = getNextScheduleTime(
      '["09:00","12:00","18:00"]',
      null,
      null,
      NOW,
      3,
      0,
      TZ,
      NOW,
      new Set(),
      { windowStartHour: 11, windowEndHour: 13 },
    )!;
    expect(t.toISOString()).toBe("2026-09-06T12:00:00.000Z");
  });

  it("interval mode is bounded by the window and resets to the next day", () => {
    // 09:00, 13:00, 17:00, 21:00 — the window admits only 09:00 and 13:00, and
    // 09:00 is inside the 5-minute buffer only if `now` is past it (it is not).
    const t = getNextScheduleTime(
      null,
      240,
      "09:00",
      NOW,
      1,
      0,
      TZ,
      NOW,
      new Set([Math.floor(Date.UTC(2026, 8, 6, 9, 0) / 60000)]),
      { windowStartHour: 9, windowEndHour: 14 },
    )!;
    expect(t.toISOString()).toBe("2026-09-06T13:00:00.000Z");
  });

  it("interval mode rolls to the NEXT day rather than posting after hours", () => {
    const lateNow = new Date("2026-09-06T13:30:00.000Z");
    const t = getNextScheduleTime(
      null,
      240,
      "09:00",
      lateNow,
      1,
      0,
      TZ,
      lateNow,
      new Set(),
      { windowStartHour: 9, windowEndHour: 14 },
    )!;
    expect(t.toISOString()).toBe("2026-09-07T09:00:00.000Z");
  });

  it("a null window is the historic 09:00-21:00 behaviour", () => {
    const stored = getNextScheduleTime(
      '["09:00","22:00"]', null, null, NOW, 2, 0, TZ, NOW, new Set(),
      { windowStartHour: null, windowEndHour: null },
    )!;
    expect(stored.toISOString()).toBe("2026-09-06T09:00:00.000Z");
  });

  it("NEVER STRANDS: a custom list wholly outside the window still schedules", () => {
    // Every configured slot is after hours. Returning null here would lose a
    // video whose row and dedup marker are already written.
    const t = getNextScheduleTime(
      '["22:00","23:00"]',
      null,
      null,
      NOW,
      2,
      0,
      TZ,
      NOW,
      new Set(),
      { windowStartHour: 9, windowEndHour: 12 },
    );
    expect(t).not.toBeNull();
    expect(t!.toISOString()).toBe("2026-09-06T22:00:00.000Z");
  });

  it("NEVER STRANDS: an interval whose slots all miss the window still schedules", () => {
    const t = getNextScheduleTime(
      null,
      600, // 09:00, 19:00 — the window below admits neither
      "09:00",
      NOW,
      1,
      0,
      TZ,
      NOW,
      new Set(),
      { windowStartHour: 13, windowEndHour: 14 },
    );
    expect(t).not.toBeNull();
  });
});
