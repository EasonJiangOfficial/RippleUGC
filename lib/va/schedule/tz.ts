/**
 * lib/va/schedule/tz.ts
 *
 * PURE calendar / timezone helpers for the VA scheduler. Zero I/O.
 *
 * Timezone math copies the DST-correct two-pass IANA pattern from
 * `lib/drive/schedule-time.ts` (rail §8b.B.11 mandates copying it rather than
 * hand-rolling UTC offsets). `date-fns-tz` is not a dependency; the project
 * ships `date-fns` v4 only, and the tz rail is an `Intl.DateTimeFormat` offset
 * computation, so no new dependency is added (project stack-minimization rule).
 *
 * DST edge behavior:
 *  - Spring-forward GAP (a wall-clock minute that does not exist, e.g. 02:30 on
 *    a US spring-forward day): `zonedWallTimeToUtc` THROWS — a nonexistent local
 *    time must never be silently mapped to the wrong instant (FIX 5).
 *  - Fall-back OVERLAP (a wall-clock minute that occurs twice): resolves to the
 *    EARLIER occurrence (the pre-transition offset), matching the two-pass rail.
 */

import type { CalendarDate } from "./types";

/** Render an instant's wall-clock fields in `timeZone` (24-hour). */
function zoneParts(instant: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = dtf.formatToParts(instant);
  const get = (t: string): number =>
    Number(parts.find((p) => p.type === t)?.value);
  let hour = get("hour");
  if (hour === 24) hour = 0; // some engines emit "24" for midnight
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour,
    minute: get("minute"),
  };
}

/** Offset (ms) of `timeZone` at `instant`: (zone wall clock) − (UTC instant). */
function tzOffsetMs(instant: Date, timeZone: string): number {
  const p = zoneParts(instant, timeZone);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return asIfUtc - instant.getTime();
}

/** Zero-pad a non-negative integer to two digits. */
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Convert a wall-clock time in `timeZone` to the absolute UTC instant.
 * Two-pass so DST boundaries resolve correctly (rail §8b.B.11 / §2.4).
 *
 * @throws Error if the requested wall-clock time does not exist in `timeZone`
 *         on that date (spring-forward gap). The instant is round-tripped back
 *         to its rendered local wall clock; a mismatch means the time is
 *         nonexistent and is rejected rather than silently snapped to the wrong
 *         wall clock. `hour`/`minute` may over/underflow (e.g. 24:00) — the
 *         comparison uses the same `Date.UTC` normalization on both sides, so a
 *         legal midnight rollover or fall-back overlap does NOT false-throw.
 */
export function zonedWallTimeToUtc(
  cal: CalendarDate,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const naiveUtc = Date.UTC(cal.year, cal.month - 1, cal.day, hour, minute);
  const off1 = tzOffsetMs(new Date(naiveUtc), timeZone);
  let utc = naiveUtc - off1;
  const off2 = tzOffsetMs(new Date(utc), timeZone);
  if (off2 !== off1) utc = naiveUtc - off2;

  // Round-trip guard (FIX 5): compare the resolved instant's rendered wall
  // clock against the *normalized* requested wall clock (via `naiveUtc`). A
  // nonexistent spring-forward local minute renders back DIFFERENTLY and is
  // rejected. Midnight rollover (24:00 → next-day 00:00) and DST fall-back
  // overlaps both normalize consistently on both sides, so they pass.
  const want = new Date(naiveUtc);
  const back = zoneParts(new Date(utc), timeZone);
  if (
    back.year !== want.getUTCFullYear() ||
    back.month !== want.getUTCMonth() + 1 ||
    back.day !== want.getUTCDate() ||
    back.hour !== want.getUTCHours() ||
    back.minute !== want.getUTCMinutes()
  ) {
    const dd = `${want.getUTCFullYear()}-${pad2(want.getUTCMonth() + 1)}-${pad2(
      want.getUTCDate(),
    )}`;
    throw new Error(
      `nonexistent local time ${pad2(want.getUTCHours())}:${pad2(
        want.getUTCMinutes(),
      )} in ${timeZone} on ${dd} (DST spring-forward gap)`,
    );
  }
  return new Date(utc);
}

/**
 * UTC instant for the START of a local calendar day, TOLERANT of a spring-
 * forward gap at midnight.
 *
 * `zonedWallTimeToUtc` / `localMinToUtc` deliberately THROW on a nonexistent
 * wall time so a mis-typed slot minute can never be silently mapped to the wrong
 * instant. A day boundary is different: it is machinery, not a user-chosen
 * minute, and it must NEVER fail. In the rare IANA zones whose clocks jump at
 * local midnight (e.g. America/Havana / America/Santiago on their spring-forward
 * date, Asia/Beirut 2026-03-29), 00:00 does not exist — `localMinToUtc(cal, 0)`
 * would throw and 500 the whole day's runsheet + ICS feed (refuter 1.1). This
 * helper runs the same DST-correct two-pass but, instead of the round-trip
 * guard, resolves a gap to the TRANSITION INSTANT — the first wall minute that
 * actually exists on that local day (e.g. 01:00 when clocks jump 00:00->01:00),
 * the correct lower bound for a day-window read. The transition instant is the
 * LATER of the two two-pass candidates (`naiveUtc - off1` vs `naiveUtc - off2`):
 * for a UTC-negative zone (America/Havana) `naiveUtc - off2` actually renders as
 * the PREVIOUS day's 23:00, so it must NOT be returned blindly.
 *
 * On every non-gap day (including a fall-back overlap, where midnight exists)
 * this returns EXACTLY the same instant as `localMinToUtc(cal, 0, timeZone)`.
 */
export function startOfLocalDayUtc(
  cal: CalendarDate,
  timeZone: string,
): Date {
  const naiveUtc = Date.UTC(cal.year, cal.month - 1, cal.day, 0, 0);
  const off1 = tzOffsetMs(new Date(naiveUtc), timeZone);
  const c1 = naiveUtc - off1;
  const off2 = tzOffsetMs(new Date(c1), timeZone);
  // No DST transition straddles the boundary -> single unambiguous midnight.
  if (off2 === off1) return new Date(c1);

  const c2 = naiveUtc - off2;
  // A transition sits at the boundary. If local midnight still EXISTS (fall-back
  // overlap), c2 is that instant (the earlier occurrence) -> match localMinToUtc.
  // If midnight does NOT exist (spring-forward gap), the day begins at the
  // transition instant, which is the LATER candidate and renders as the first
  // wall minute that exists (e.g. 01:00) rather than throwing.
  const back = zoneParts(new Date(c2), timeZone);
  const c2IsMidnight =
    back.year === cal.year &&
    back.month === cal.month &&
    back.day === cal.day &&
    back.hour === 0 &&
    back.minute === 0;
  if (c2IsMidnight) return new Date(c2);
  return new Date(Math.max(c1, c2));
}

/** Parse a strict "YYYY-MM-DD" date string into a CalendarDate. */
export function parseDateISO(dateISO: string): CalendarDate {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateISO);
  if (!m) {
    throw new Error(`Invalid dateISO (expected YYYY-MM-DD): "${dateISO}"`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`Invalid calendar date: "${dateISO}"`);
  }
  return { year, month, day };
}

/** Decompose a UTC instant into its local calendar date + minutes-from-midnight
 *  in `timeZone`. Inverse of `localMinToUtc` (round-trips to the wall minute). */
export function instantToLocal(
  instant: Date,
  timeZone: string,
): { cal: CalendarDate; min: number } {
  const p = zoneParts(instant, timeZone);
  return {
    cal: { year: p.year, month: p.month, day: p.day },
    min: p.hour * 60 + p.minute,
  };
}

/** Add `n` whole days to a CalendarDate (handles month/year rollover). */
export function addCalendarDays(cal: CalendarDate, n: number): CalendarDate {
  const d = new Date(Date.UTC(cal.year, cal.month - 1, cal.day));
  d.setUTCDate(d.getUTCDate() + n);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/**
 * Materialize a minutes-from-midnight value on a calendar date into a UTC
 * instant, honoring the IANA timezone (DST-correct). `localMin` must be within
 * [0, 1440); day rollover is the caller's responsibility (via `addCalendarDays`).
 *
 * @throws Error if `localMin` names a nonexistent spring-forward wall time
 *         (delegated to `zonedWallTimeToUtc`).
 */
export function localMinToUtc(
  cal: CalendarDate,
  localMin: number,
  timeZone: string,
): Date {
  const hour = Math.floor(localMin / 60);
  const minute = localMin % 60;
  return zonedWallTimeToUtc(cal, hour, minute, timeZone);
}
