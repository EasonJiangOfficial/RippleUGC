/**
 * Schedule-time computation for the Google Drive auto-poster.
 *
 * Pure functions (no DB / queue / Redis) so the worker can import them AND
 * they can be unit-tested directly — extracted out of worker/index.ts's
 * processDriveWatchFolder() loop.
 *
 * Timezones: custom slot strings ("HH:MM") and the interval start time are
 * interpreted in the folder's IANA `timeZone` (captured from the creator's
 * browser when they save the Drive folder). A creator's "9:00 AM" therefore
 * schedules at their local 9am, not 09:00 in the worker process timezone.
 * When `timeZone` is null (legacy folders saved before this shipped) the
 * times fall back to the worker's local timezone — the prior behavior — so
 * nothing changes until the folder is re-saved.
 */

// ─── Calendar / timezone helpers ───────────────────────────────────────────

interface CalendarDate {
  year: number;
  month: number; // 1-based
  day: number;
}

/** Render an instant's wall-clock fields in `timeZone` (24-hour). */
function zoneParts(instant: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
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
    second: get("second"),
  };
}

/**
 * Offset (ms) of `timeZone` at `instant`: (zone wall clock) − (UTC instant).
 * Negative west of UTC (e.g. −4h for US Eastern in summer), positive east.
 */
function tzOffsetMs(instant: Date, timeZone: string): number {
  const p = zoneParts(instant, timeZone);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asIfUtc - instant.getTime();
}

/**
 * Convert a wall-clock time in `timeZone` to the absolute UTC instant.
 * Two-pass so DST boundaries (where the offset differs before/after the
 * target instant) resolve correctly. For the rare nonexistent wall time in a
 * spring-forward gap, the result is deterministic and within an hour.
 */
function zonedWallTimeToUtc(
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
  return new Date(utc);
}

/** The local calendar date of `instant` — in `timeZone` if given, else the
 *  worker's local timezone (legacy behavior). */
function calendarDate(instant: Date, timeZone: string | null): CalendarDate {
  if (timeZone) {
    const p = zoneParts(instant, timeZone);
    return { year: p.year, month: p.month, day: p.day };
  }
  return {
    year: instant.getFullYear(),
    month: instant.getMonth() + 1,
    day: instant.getDate(),
  };
}

/** Add `n` calendar days to a CalendarDate (handles month/year rollover). */
function addDays(cal: CalendarDate, n: number): CalendarDate {
  const d = new Date(Date.UTC(cal.year, cal.month - 1, cal.day));
  d.setUTCDate(d.getUTCDate() + n);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/** Materialize a wall-clock H:M on a calendar date into a UTC instant — in
 *  `timeZone` if given, else the worker's local timezone (legacy behavior). */
function materialize(
  cal: CalendarDate,
  hour: number,
  minute: number,
  timeZone: string | null,
): Date {
  if (timeZone) return zonedWallTimeToUtc(cal, hour, minute, timeZone);
  return new Date(cal.year, cal.month - 1, cal.day, hour, minute, 0, 0);
}

// ─── Public API ──────────────────────────────────────────────────────────

/**
 * Parse a DriveWatchFolder.customTimes JSON blob into a sorted list of
 * "HH:MM" slot strings. Malformed entries are dropped; an invalid blob or a
 * non-array yields []. Sorted ascending so slots always fill earliest-first
 * regardless of the order they were saved in ("HH:MM" sorts lexicographically
 * == chronologically).
 */
export function parseCustomTimes(customTimes: string | null): string[] {
  if (!customTimes) return [];
  try {
    const raw = JSON.parse(customTimes);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (t): t is string =>
          typeof t === "string" && /^\d{2}:\d{2}$/.test(t),
      )
      .sort();
  } catch {
    return [];
  }
}

/** Exported for direct unit testing of the timezone conversion. */
export { zonedWallTimeToUtc };

/**
 * Decide when the next auto-imported Drive video should be scheduled.
 *
 * Custom-times mode: the slot list IS the daily cadence (the planner keeps
 * exactly one slot per videos/day target). We walk forward day-by-day from
 * the later of {today, the last scheduled post} and return the first slot
 * that is both strictly after the last scheduled post AND clears the 5-min
 * publish buffer. This fills EVERY slot each day
 * (09:00 → 11:00 → … → next day 09:00 …).
 *
 * Slots and the interval start time are interpreted in `timeZone` (the
 * folder's IANA zone) — so the candidate compared below is an absolute
 * instant. With `timeZone` null they fall back to the worker's local tz.
 *
 * The previous logic returned `parsedTimes[0]` on `lastScheduledAt + 1 day`
 * whenever a per-day counter tripped, so any video beyond the first day's
 * remaining slots dripped one-per-day at ONLY the first slot — the bug that
 * made e.g. a 3-slot [09,12,16] schedule collapse to a single 09:00 post each
 * subsequent day. Driving purely off the slot list + lastScheduledAt also
 * stops pre-existing posts (a manual post, legacy interval rows) from eating
 * into the day's slot budget.
 *
 * Interval / default modes are unchanged (aside from the same tz handling).
 *
 * @param timeZone IANA zone the wall-clock times are expressed in; null →
 *   worker-local (legacy).
 * @param now Injectable clock for deterministic tests; defaults to real time.
 */
export function getNextScheduleTime(
  customTimes: string | null,
  scheduleInterval: number | null,
  scheduleStartTime: string | null,
  lastScheduledAt: Date,
  dailyVideos: number,
  scheduledTodayCount: number,
  timeZone: string | null = null,
  now: Date = new Date(),
): Date | null {
  const startTime = scheduleStartTime ?? "09:00";
  const [startH, startM] = startTime.split(":").map(Number);
  const minBufferMs = 5 * 60 * 1000;
  const minTimeMs = now.getTime() + minBufferMs; // 5-min publish buffer
  const lastMs = lastScheduledAt.getTime();

  // ── CUSTOM TIMES ────────────────────────────────────────────────────────
  const slots = parseCustomTimes(customTimes);
  if (slots.length > 0) {
    // Anchor on the local calendar date of the later of {now, last
    // scheduled}, then advance a day at a time. A non-empty slot list always
    // yields a qualifying slot within two days, so 366 is just a backstop.
    const anchorInstant = new Date(Math.max(lastMs, now.getTime()));
    const anchorCal = calendarDate(anchorInstant, timeZone);
    for (let dayOffset = 0; dayOffset < 366; dayOffset++) {
      const cal = addDays(anchorCal, dayOffset);
      for (const slot of slots) {
        const [h, m] = slot.split(":").map(Number);
        const candidate = materialize(cal, h, m, timeZone);
        const ms = candidate.getTime();
        if (ms > lastMs && ms >= minTimeMs) {
          return candidate;
        }
      }
    }
    return null; // unreachable for a non-empty slot list
  }

  // ── INTERVAL / default modes (no custom times) ──────────────────────────
  // Daily limit reached → push to next day at the configured start time.
  if (scheduledTodayCount >= dailyVideos) {
    const nextCal = addDays(calendarDate(lastScheduledAt, timeZone), 1);
    return materialize(nextCal, startH, startM, timeZone);
  }

  if (scheduleInterval) {
    const intervalMs = scheduleInterval * 60 * 1000;

    if (scheduledTodayCount === 0) {
      // First post of the day at the configured start time.
      const todayStart = materialize(calendarDate(now, timeZone), startH, startM, timeZone);
      if (todayStart.getTime() >= minTimeMs) return todayStart;
      // Start time too close or already passed — post in 5 min.
      return new Date(minTimeMs);
    }

    // Subsequent posts: interval after the last scheduled post (instant math).
    const nextMs = lastMs + intervalMs;
    if (nextMs < minTimeMs) return new Date(minTimeMs);
    return new Date(nextMs);
  }

  // Fallback: 30 minutes from last scheduled.
  return new Date(lastMs + 30 * 60 * 1000);
}
