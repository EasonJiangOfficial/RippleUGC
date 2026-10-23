/**
 * lib/drive/post-window.ts — THE DAILY HOURS A DRIVE FOLDER MAY POST IN.
 *
 * ═══ THE ASK (owner, 2026-08-31) ══════════════════════════════════════════
 * *"the user should be able to select … the hour time frames every day"*.
 *
 * 09:00–21:00 was already the shape of the feature, but only as a SEED: two
 * literals in `buildEvenSpreadCustomTimes` and a copy of the same two literals
 * in `DriveAutoPostSettings`, used once to lay out the initial slot list and
 * then never consulted again. Nothing stored it, nothing enforced it, and
 * interval mode — which generates its slots at schedule time and not from the
 * saved list at all — never saw it. So this module makes the window a real
 * stored setting that the ALLOCATOR honours, and the old literals become its
 * defaults.
 *
 * ═══ WHOSE CLOCK (the timezone answer) ════════════════════════════════════
 * The creator's, and the folder ALREADY RECORDS IT. `DriveWatchFolder.timezone`
 * is an IANA zone captured from the creator's browser, and both the custom slot
 * strings and the interval start time are already interpreted in it
 * (`lib/drive/schedule-time.ts`). A window stored as two wall-clock hours in
 * that same zone therefore needs NO new timezone decision and cannot disagree
 * with the times displayed beside it: "9 to 21" means the creator's 9am to 9pm,
 * through DST, wherever they are.
 *
 * ⚠️ STORED AS WALL CLOCK, COMPARED AS INSTANTS. The columns are two small
 * integers, but nothing ever compares them to a clock directly: the allocator
 * materializes each candidate slot into an absolute instant through the
 * folder's zone and then tests it. Comparing "14:00" strings would be wrong
 * across a DST boundary for exactly the reason `lib/scheduling/lead-time.ts`
 * gives for using epoch milliseconds.
 *
 * ⚠️ THE WINDOW NEVER STRANDS A FILE. A Drive import has already written its
 * Video row and its dedup marker by the time a slot is chosen, so a schedule
 * that resolves to `null` loses the video permanently. Every consumer therefore
 * treats a window that would empty the candidate list as advisory and falls
 * back to the unwindowed behaviour rather than returning nothing.
 *
 * Legacy folders store NULL for both columns and read as 09:00–21:00 — the
 * behaviour they have today — so nothing changes until a creator edits it.
 */

/** The historic seed literals, now the defaults. */
export const DRIVE_WINDOW_DEFAULT_START_HOUR = 9;
export const DRIVE_WINDOW_DEFAULT_END_HOUR = 21;

/** A resolved window as minutes-of-day, both ends INCLUSIVE. */
export interface DriveWindow {
  readonly startHour: number;
  readonly endHour: number;
  readonly startMinuteOfDay: number;
  readonly endMinuteOfDay: number;
}

/**
 * Resolve the stored pair into a usable window.
 *
 * FAIL SOFT, ON PURPOSE. A null, a non-integer, an out-of-range hour or an
 * inverted pair all fall back to the default window instead of throwing or
 * yielding an empty one — this runs inside the worker's import loop, where the
 * alternative to a sane window is a stranded video.
 */
export function resolveDriveWindow(
  startHour: number | null | undefined,
  endHour: number | null | undefined,
): DriveWindow {
  const ok = (h: number | null | undefined): h is number =>
    typeof h === "number" && Number.isInteger(h) && h >= 0 && h <= 23;
  let start = ok(startHour) ? startHour : DRIVE_WINDOW_DEFAULT_START_HOUR;
  let end = ok(endHour) ? endHour : DRIVE_WINDOW_DEFAULT_END_HOUR;
  if (start > end) {
    start = DRIVE_WINDOW_DEFAULT_START_HOUR;
    end = DRIVE_WINDOW_DEFAULT_END_HOUR;
  }
  return {
    startHour: start,
    endHour: end,
    startMinuteOfDay: start * 60,
    endMinuteOfDay: end * 60,
  };
}

/** Is this wall-clock time inside the window? Both ends inclusive. */
export function isWithinDriveWindow(
  hour: number,
  minute: number,
  window: DriveWindow,
): boolean {
  const mins = hour * 60 + minute;
  return mins >= window.startMinuteOfDay && mins <= window.endMinuteOfDay;
}

/** {@link isWithinDriveWindow} for an "HH:MM" slot string. Bad input passes. */
export function slotIsWithinDriveWindow(
  slot: string,
  window: DriveWindow,
): boolean {
  const [h, m] = slot.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return true;
  return isWithinDriveWindow(h, m, window);
}

/**
 * The save-time refusal, shared by the route and the panel so the two cannot
 * disagree about what a valid window is. Returns null when the pair is fine.
 *
 * Deliberately stricter than {@link resolveDriveWindow}: a creator who types an
 * inverted window should be TOLD, not silently reset to 9-21 behind their back.
 */
export function driveWindowError(
  startHour: number | null | undefined,
  endHour: number | null | undefined,
): string | null {
  if (startHour === null || startHour === undefined) return null;
  if (endHour === null || endHour === undefined) return null;
  const bad = (h: number): boolean =>
    !Number.isInteger(h) || h < 0 || h > 23;
  if (bad(startHour) || bad(endHour)) {
    return "Posting hours must be whole hours between 0 and 23.";
  }
  if (startHour > endHour) {
    return "The last posting hour has to be the same as or later than the first one.";
  }
  return null;
}

/** How the window reads on screen and in a refusal. 24-hour, like the pickers. */
export function formatDriveWindow(window: DriveWindow): string {
  const hh = (h: number): string => `${String(h).padStart(2, "0")}:00`;
  return `${hh(window.startHour)} to ${hh(window.endHour)}`;
}

/**
 * Evenly spaced "HH:MM" slots across the window — the daily cadence seed.
 *
 * ⚠️ IT LIVES HERE, NOT IN lib/drive/custom-times.ts, BECAUSE OF ONE IMPORT.
 * `custom-times.ts` imports `prisma` for its campaign-sync helper, and the
 * `"use client"` Drive settings panel needs this same spread — so leaving it
 * there meant either Prisma in the browser bundle or a THIRD copy of the 9-to-21
 * literals in the panel (which is what existed). This module is pure, so both
 * sides import the one implementation. `custom-times.ts` re-exports it for its
 * existing callers.
 */
export function buildEvenSpreadCustomTimes(
  dailyVideos: number,
  windowStartHour?: number | null,
  windowEndHour?: number | null,
): string[] {
  if (dailyVideos <= 0) return [];
  const { startHour, endHour } = resolveDriveWindow(
    windowStartHour,
    windowEndHour,
  );
  const step = Math.max(1, Math.floor((endHour - startHour) / dailyVideos));
  const times: string[] = [];
  for (let i = 0; i < dailyVideos; i++) {
    const hour = Math.min(endHour, startHour + i * step);
    times.push(`${String(hour).padStart(2, "0")}:00`);
  }
  return times;
}
