/**
 * Schedule-time computation for the Google Drive auto-poster.
 *
 * Pure functions (no DB / queue / Redis) so the worker can import them AND
 * they can be unit-tested directly — extracted out of worker/index.ts's
 * processDriveWatchFolder() loop.
 *
 * NOTE on timezones: custom slot strings ("HH:MM") are interpreted in the
 * *worker process* timezone (UTC on Railway) — there is no per-folder/user
 * timezone stored yet, so a creator's "9:00 AM" is currently scheduled at
 * 09:00 UTC. Fixing the wall-clock offset needs a stored IANA timezone
 * (capture from the browser on save + a tz-aware conversion here); tracked
 * separately. This module's job is to pick the right *slot*, in order.
 */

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
 * The previous logic returned `parsedTimes[0]` on `lastScheduledAt + 1 day`
 * whenever a per-day counter tripped, so any video beyond the first day's
 * remaining slots dripped one-per-day at ONLY the first slot — the bug that
 * made e.g. a 3-slot [09,12,16] schedule collapse to a single 09:00 post each
 * subsequent day. Driving purely off the slot list + lastScheduledAt also
 * stops pre-existing posts (a manual post, legacy interval rows) from eating
 * into the day's slot budget.
 *
 * Interval / default modes are unchanged.
 *
 * @param now Injectable clock for deterministic tests; defaults to real time.
 */
export function getNextScheduleTime(
  customTimes: string | null,
  scheduleInterval: number | null,
  scheduleStartTime: string | null,
  lastScheduledAt: Date,
  dailyVideos: number,
  scheduledTodayCount: number,
  now: Date = new Date(),
): Date | null {
  const startTime = scheduleStartTime ?? "09:00";
  const [startH, startM] = startTime.split(":").map(Number);
  const minBufferMs = 5 * 60 * 1000;
  const minTime = new Date(now.getTime() + minBufferMs); // 5-min publish buffer

  // ── CUSTOM TIMES ────────────────────────────────────────────────────────
  const slots = parseCustomTimes(customTimes);
  if (slots.length > 0) {
    // Start scanning from midnight of the later of {today, last scheduled},
    // then advance a day at a time. A non-empty slot list always yields a
    // qualifying slot within two days, so the 366 bound is just a backstop.
    const anchor = new Date(Math.max(lastScheduledAt.getTime(), now.getTime()));
    anchor.setHours(0, 0, 0, 0);
    for (let dayOffset = 0; dayOffset < 366; dayOffset++) {
      const day = new Date(anchor);
      day.setDate(day.getDate() + dayOffset);
      for (const slot of slots) {
        const [h, m] = slot.split(":").map(Number);
        const candidate = new Date(day);
        candidate.setHours(h, m, 0, 0);
        if (candidate > lastScheduledAt && candidate >= minTime) {
          return candidate;
        }
      }
    }
    return null; // unreachable for a non-empty slot list
  }

  // ── INTERVAL / default modes (no custom times) ──────────────────────────
  // Daily limit reached → push to next day at the configured start time.
  if (scheduledTodayCount >= dailyVideos) {
    const nextDay = new Date(lastScheduledAt);
    nextDay.setDate(nextDay.getDate() + 1);
    nextDay.setHours(startH, startM, 0, 0);
    return nextDay;
  }

  if (scheduleInterval) {
    const intervalMs = scheduleInterval * 60 * 1000;

    if (scheduledTodayCount === 0) {
      // First post of the day
      const todayStart = new Date(now);
      todayStart.setHours(startH, startM, 0, 0);
      if (todayStart.getTime() >= now.getTime() + minBufferMs) return todayStart;
      // Start time too close or already passed — post in 5 min
      return new Date(now.getTime() + minBufferMs);
    }

    // Subsequent posts: interval after the last scheduled post
    const next = new Date(lastScheduledAt.getTime() + intervalMs);
    if (next.getTime() < now.getTime() + minBufferMs) {
      return new Date(now.getTime() + minBufferMs);
    }
    return next;
  }

  // Fallback: 30 minutes from last scheduled
  return new Date(lastScheduledAt.getTime() + 30 * 60 * 1000);
}
