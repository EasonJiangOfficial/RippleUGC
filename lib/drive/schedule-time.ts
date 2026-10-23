import { buildEvenSpreadCustomTimes } from "./custom-times";
import {
  isWithinDriveWindow,
  resolveDriveWindow,
  slotIsWithinDriveWindow,
} from "./post-window";
import { scheduleLeadTime } from "@/lib/scheduling/lead-time";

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

/** One formatter per zone: building one costs far more than using it, and a sweep formats thousands of instants. */
const ZONE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

/** Render an instant's wall-clock fields in `timeZone` (24-hour). */
function zoneParts(instant: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  let dtf = ZONE_FORMATTERS.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    ZONE_FORMATTERS.set(timeZone, dtf);
  }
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

/**
 * The instant of local midnight (00:00) on the calendar day of `instant` —
 * in `timeZone` if given, else the worker's local timezone (legacy behavior).
 * Used by the worker to compute a timezone-correct "start of today" boundary
 * for the per-day video cap and the occupied-slot query, so a creator's
 * "today" follows their wall clock, not the worker's UTC clock.
 */
export function startOfDayInstant(instant: Date, timeZone: string | null): Date {
  return materialize(calendarDate(instant, timeZone), 0, 0, timeZone);
}

/** Local calendar day ("yyyy-mm-dd") and 24-hour clock hour of `instant` in `timeZone`. */
export function zonedClock(instant: Date, timeZone: string): { day: string; hour: number } {
  const p = zoneParts(instant, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, hour: p.hour };
}

/**
 * The first instant of local day `cal`: its midnight, or, where a DST jump
 * skips midnight (America/Santiago 2026-09-06), the instant the gap ends.
 */
function startOfZonedDay(cal: CalendarDate, timeZone: string): Date {
  const t = zonedWallTimeToUtc(cal, 0, 0, timeZone);
  if (zoneParts(t, timeZone).day === cal.day) return t;
  // t fell back into the previous day; step forward by the size of the jump.
  const later = new Date(t.getTime() + 3 * 60 * 60 * 1000);
  return new Date(t.getTime() + tzOffsetMs(later, timeZone) - tzOffsetMs(t, timeZone));
}

/** The [start, end) instants of local calendar day `day` ("yyyy-mm-dd") in `timeZone`. DST-correct: 23h / 25h days come out as such. */
export function zonedDayWindow(day: string, timeZone: string): { start: Date; end: Date } {
  const [year, month, d] = day.split("-").map(Number);
  const cal = { year, month, day: d };
  return {
    start: startOfZonedDay(cal, timeZone),
    end: startOfZonedDay(addDays(cal, 1), timeZone),
  };
}

/** Normalize an absolute instant to its epoch-minute — the key the slot
 *  allocator uses to decide whether a configured slot is already taken. Both
 *  the candidate slot instants and the existing posts' `scheduledAt` are
 *  reduced through this, so a post lands on a slot iff their minutes match. */
export function slotKey(instant: Date): number {
  return Math.floor(instant.getTime() / 60000);
}


/**
 * ⛳ THE TWO THINGS A DRIVE SLOT NEEDS THAT THE POSITIONAL LIST NEVER CARRIED.
 *
 * Trailing and optional, so all ~40 existing call sites keep compiling and
 * keep their exact behaviour. Nine positional parameters is already one too
 * many; a tenth and an eleventh would be unreadable at every call site.
 */
export interface DriveScheduleOptions {
  /**
   * Is this folder's auto-post going out on the BOOSTED (partner) rail?
   *
   * ⚠️ THE 3-HOUR RULE HAD NOT REACHED DRIVE. `lib/scheduling/lead-time.ts`
   * owns the boosted minimum (owner ruling 2026-08-31, *"for boosted posting
   * the scheduled posting time has to be 3 hours ahead of current time"*) and
   * five files import it — none of them Drive and none of them the worker. This
   * path had its own 5-minute literal instead, so a boosted Drive import could
   * be handed to the partner ten minutes before it was due, which nobody can
   * service. The number is NOT repeated here: the buffer below is whatever
   * `scheduleLeadTime` says, so the two can never drift.
   */
  readonly boosted?: boolean;
  /**
   * Is the imported post HELD for approval (a brand gate, or a planned row's
   * own "Require approval")? A held Boosted post needs 4 hours
   * (lib/scheduling/lead-time.ts HELD_BOOSTED_MIN_LEAD_MS), so nobody is left
   * with a post whose approval window closed before it was imported. Nobody
   * is there to read a refusal, so the slot moves instead.
   */
  readonly held?: boolean;
  /** Daily window, wall clock in `timeZone`. Null/absent → 09:00-21:00. */
  readonly windowStartHour?: number | null;
  readonly windowEndHour?: number | null;
}

const NO_OCCUPIED_SLOTS: ReadonlySet<number> = new Set();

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

/**
 * Resolve the slot list the worker should use. When the saved customTimes
 * count drifted from Campaign.dailyVideos (common after a brand/admin edits
 * the target without the creator re-saving Drive settings), regenerate the
 * even spread so uploads schedule at the right cadence immediately.
 */
export function resolveEffectiveCustomSlots(
  customTimes: string | null,
  dailyVideos: number,
): string[] {
  const parsed = parseCustomTimes(customTimes);
  if (parsed.length === 0) return [];
  const target = Math.max(1, dailyVideos);
  if (parsed.length === target) return parsed;
  if (parsed.length > target) return parsed.slice(0, target);
  return buildEvenSpreadCustomTimes(target);
}

/** Exported for direct unit testing of the timezone conversion. */
export { zonedWallTimeToUtc };

/**
 * Decide when the next auto-imported Drive video should be scheduled.
 *
 * Custom-times mode is a SLOT ALLOCATOR, not an append cursor. The slot list
 * is the daily cadence (the planner keeps one slot per videos/day target).
 * We walk forward day-by-day from TODAY (in the folder's timezone) and return
 * the EARLIEST OPEN slot — one that (a) clears the 5-min publish buffer and
 * (b) isn't already taken by an existing post — while never exceeding the
 * per-day cap of `min(slots, dailyVideos)`. As each Drive file in a batch is
 * scheduled the worker adds its slot to `occupiedSlotKeys`, so the next file
 * takes the next open slot. This fills 09:00 → 11:00 → … → next day 09:00.
 *
 * Why this changed: the previous logic anchored on `max(now, lastScheduledAt)`
 * where `lastScheduledAt` was the campaign-wide MAX `scheduledAt`, and only
 * returned slots strictly AFTER it. So a single far-future post — a manual
 * post, a prior large batch, or a second Drive folder on the same campaign —
 * dragged every new upload past that anchor ("goes long") instead of filling
 * the open slots starting now. Driving off `occupiedSlotKeys` + the per-day
 * cap fixes that and also stops off-slot posts (e.g. a 03:15 manual post) from
 * blocking the 09:00/12:00/16:00 slots, since only exact slot minutes count as
 * occupied.
 *
 * Slots and the interval start time are interpreted in `timeZone` (the
 * folder's IANA zone) — so the candidate compared below is an absolute
 * instant. With `timeZone` null they fall back to the worker's local tz.
 *
 * Interval mode (owner decision 2026-07-16) is DECOUPLED from
 * `Campaign.dailyVideos`: slots are `startTime + k*interval` while the slot
 * still lands in the SAME calendar day (folder tz), then reset to the next day
 * at `startTime` — daytime only, never an overnight post. It ignores
 * `scheduledTodayCount`/`dailyVideos` and instead honors a strict monotonic
 * floor (never at or before `lastScheduledAt`) AND consults `occupiedSlotKeys`
 * like custom mode so an occupied slot advances to the next free one. The
 * legacy no-interval/no-custom fallback still uses the `dailyVideos` cap.
 *
 * @param timeZone IANA zone the wall-clock times are expressed in; null →
 *   worker-local (legacy).
 * @param now Injectable clock for deterministic tests; defaults to real time.
 * @param occupiedSlotKeys Epoch-minute keys (see {@link slotKey}) of posts
 *   that already reserve a slot for this campaign. Custom mode only.
 */
/** Parse "HH:MM" with a real range check. Returns null for any invalid value. */
function parseHm(time: string): { hour: number; minute: number } | null {
  const [h, m] = time.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return { hour: h, minute: m };
}

export function getNextScheduleTime(
  customTimes: string | null,
  scheduleInterval: number | null,
  scheduleStartTime: string | null,
  lastScheduledAt: Date,
  dailyVideos: number,
  scheduledTodayCount: number,
  timeZone: string | null = null,
  now: Date = new Date(),
  occupiedSlotKeys: ReadonlySet<number> = NO_OCCUPIED_SLOTS,
  options: DriveScheduleOptions = {},
): Date | null {
  const startTime = scheduleStartTime ?? "09:00";
  // Guard a malformed/legacy/out-of-RANGE start time. The server zod schema
  // (`/^\d{2}:\d{2}$/`) validates digit SHAPE only, so a legacy row or any
  // non-UI API client can persist "bad" (→ NaN), "24:00", or "26:30" (hour
  // ≥ 24). NaN would materialize an Invalid Date; an hour ≥ 24 sets
  // startMinOfDay ≥ 1440, so the dense-cadence loop below (`mins < 24*60`)
  // never executes and the whole function returns null — silently stranding
  // the imported file (its Video row + dedup marker are already written, so it
  // is never re-picked). parseHm range-checks H 0-23 / M 0-59 and returns null
  // for ANY invalid value; fall back to the 09:00 default so every mode always
  // yields a real daytime instant, never null or an Invalid Date.
  const parsedStart = parseHm(startTime);
  const startH = parsedStart?.hour ?? 9;
  const startM = parsedStart?.minute ?? 0;
  // The publish buffer. On the NORMAL rail this is the same short buffer Drive
  // has always used; on the BOOSTED rail it is the shared 3-hour partner lead
  // time, read from lib/scheduling/lead-time.ts rather than written out again.
  const minBufferMs = options.boosted
    ? scheduleLeadTime({ boosted: true, needsApproval: options.held }).ms
    : 5 * 60 * 1000;
  const minTimeMs = now.getTime() + minBufferMs;
  const window = resolveDriveWindow(
    options.windowStartHour,
    options.windowEndHour,
  );
  const lastMs = lastScheduledAt.getTime();

  // ── CUSTOM TIMES ────────────────────────────────────────────────────────
  const allSlots = resolveEffectiveCustomSlots(customTimes, dailyVideos);
  // ⚠️ THE WINDOW NEVER STRANDS A FILE. A Drive import has already written its
  // Video row and its dedup marker by the time it asks for a slot, so returning
  // null loses the video for good. If the window would leave NO slot at all the
  // saved list wins — a stale out-of-window list is a scheduling annoyance; an
  // empty candidate set is data loss.
  const inWindow = allSlots.filter((slot) =>
    slotIsWithinDriveWindow(slot, window),
  );
  const slots = inWindow.length > 0 ? inWindow : allSlots;
  if (slots.length > 0) {
    // Per-day cap follows the campaign target — slot list is already expanded
    // to match dailyVideos when the saved JSON was stale.
    const perDayCap = Math.max(1, dailyVideos);
    // Walk forward from TODAY (in the folder's tz). A non-empty slot list with
    // remaining capacity always resolves within ~perDayCap days, so 366 is a
    // backstop against an all-occupied year (effectively unreachable).
    const startCal = calendarDate(now, timeZone);
    for (let dayOffset = 0; dayOffset < 366; dayOffset++) {
      const cal = addDays(startCal, dayOffset);
      let filledToday = 0;
      let firstOpen: Date | null = null;
      for (const slot of slots) {
        const [h, m] = slot.split(":").map(Number);
        const candidate = materialize(cal, h, m, timeZone);
        if (occupiedSlotKeys.has(slotKey(candidate))) {
          filledToday++; // this slot is already taken on this day
          continue;
        }
        // First open slot that clears the publish buffer wins (slots are
        // pre-sorted ascending, so the first qualifying one is the earliest).
        if (firstOpen === null && candidate.getTime() >= minTimeMs) {
          firstOpen = candidate;
        }
      }
      if (filledToday >= perDayCap) continue; // day already at the cap
      if (firstOpen) return firstOpen;
      // else: every open slot today is in the past / buffer — roll to next day
    }
    // Reached only if every configured slot is occupied (or the per-day cap is
    // met) on all 366 days from today — an all-occupied year for this campaign.
    // This branch anchors on `now` (not lastScheduledAt) and floors on the 5-min
    // buffer, not lastMs, so it never had the far-future stranding bug; under
    // realistic occupancy a free slot is always found first. All-slots-taken
    // backstop, not a genuinely unreachable line.
    return null;
  }

  // ── INTERVAL MODE (no custom times) ─────────────────────────────────────
  // DECOUPLED from Campaign.dailyVideos (owner decision 2026-07-16): interval
  // slots are startTime + k*interval and reset to the NEXT day at startTime
  // after the last slot that still lands in the SAME calendar day (folder tz)
  // — daytime only, never an overnight post. The dailyVideos per-day cap does
  // NOT apply here: it defaults to 1 and the interval UI cannot set it, so the
  // old cap gate collapsed every interval to a single startTime post per day.
  // Collisions are avoided by (a) a strict monotonic floor (never schedule at
  // or before lastScheduledAt) and (b) consulting occupiedSlotKeys like custom
  // mode, so an occupied slot advances to the next free one — same-day first,
  // then the next day's sequence. A duplicate scheduledAt is never emitted.
  if (scheduleInterval && scheduleInterval > 0) {
    const intervalMin = scheduleInterval;

    if (intervalMin >= 24 * 60) {
      // Sparse cadence (interval ≥ 24h): one post per posting day at startTime,
      // spaced every ceil(intervalMin / 1440) CALENDAR days. Anchored on
      // lastScheduledAt's day so the stride survives across polls; monotonic,
      // buffered, and collision-checked. The 4000-step guard is an unreachable
      // backstop against a pathological far-future lastScheduledAt.
      const dayStride = Math.ceil(intervalMin / (24 * 60));
      let cal = calendarDate(lastScheduledAt, timeZone);
      for (let step = 0; step < 4000; step++) {
        const candidate = materialize(cal, startH, startM, timeZone);
        if (
          candidate.getTime() > lastMs &&
          candidate.getTime() >= minTimeMs &&
          !occupiedSlotKeys.has(slotKey(candidate))
        ) {
          return candidate;
        }
        cal = addDays(cal, dayStride);
      }
      // Reached only if all 4000 strided candidates from lastScheduledAt's day
      // are occupied, OR a pathological far-PAST lastScheduledAt with a tiny
      // stride can't reach now+buffer within 4000 strides (~11 years at a 1-day
      // stride). This branch already anchors on lastScheduledAt, so a FUTURE
      // lastScheduledAt qualifies within one or two strides — no far-future
      // stranding here. All-slots-taken / pathological-past backstop.
      return null;
    }

    // Dense cadence (interval < 24h): multiple same-day slots. Walk forward
    // from the LATER of TODAY and lastScheduledAt's day (both folder tz),
    // mirroring the sparse branch's `calendarDate(lastScheduledAt)` anchor.
    // Anchoring at `now` ALONE stranded imports whose lastScheduledAt was more
    // than 366 days in the FUTURE (a manual far-future post, or accumulation):
    // every in-day candidate over the next 366 days failed the monotonic floor
    // (candidate <= lastMs), so the scan fell through to null and the worker —
    // which has already written the Video row + driveFileId dedup marker —
    // permanently stranded the file. Taking max(today, lastScheduledAt-day)
    // starts the walk where candidates can actually clear the floor, while the
    // LATER-of keeps the anchor at TODAY whenever lastScheduledAt is in the past
    // (so present-day free slots are never skipped). The earliest in-day slot
    // that is free, clears the publish buffer, and is strictly after
    // lastScheduledAt wins. When a day's slots are all taken/past, the sequence
    // resets to the NEXT day at startTime (never wrapping overnight).
    const startMinOfDay = startH * 60 + startM;
    // Same never-strand rule as custom mode: if the window admits NO candidate
    // in the whole day, ignore it rather than returning null and losing the
    // already-imported video.
    let windowAdmitsASlot = false;
    for (let mins = startMinOfDay; mins < 24 * 60; mins += intervalMin) {
      if (isWithinDriveWindow(Math.floor(mins / 60), mins % 60, window)) {
        windowAdmitsASlot = true;
        break;
      }
    }
    const nowCal = calendarDate(now, timeZone);
    const lastCal = calendarDate(lastScheduledAt, timeZone);
    // Both are wall-clock dates in the SAME tz, so their (y,m,d) tuples compare
    // directly via a UTC-midnight epoch — no offset math needed.
    const startCal =
      Date.UTC(lastCal.year, lastCal.month - 1, lastCal.day) >
      Date.UTC(nowCal.year, nowCal.month - 1, nowCal.day)
        ? lastCal
        : nowCal;
    for (let dayOffset = 0; dayOffset < 366; dayOffset++) {
      const cal = addDays(startCal, dayOffset);
      // The window bounds the in-day walk. `startMinOfDay` still sets the
      // PHASE (slots stay startTime + k*interval), so a start time before the
      // window simply skips the candidates that fall outside it rather than
      // shifting the whole cadence.
      for (let mins = startMinOfDay; mins < 24 * 60; mins += intervalMin) {
        if (
          windowAdmitsASlot &&
          !isWithinDriveWindow(Math.floor(mins / 60), mins % 60, window)
        ) {
          continue; // outside the creator's posting hours
        }
        const candidate = materialize(
          cal,
          Math.floor(mins / 60),
          mins % 60,
          timeZone,
        );
        if (occupiedSlotKeys.has(slotKey(candidate))) continue; // slot taken
        if (candidate.getTime() <= lastMs) continue; // monotonic floor
        if (candidate.getTime() < minTimeMs) continue; // 5-min publish buffer
        return candidate; // earliest open in-day slot wins
      }
      // Every in-day slot today is taken or in the past — reset to next day.
    }
    // Reached only if occupiedSlotKeys blocks EVERY in-day slot on all 366 days
    // from the anchor (a fully-occupied year for this campaign). With the anchor
    // fix a free slot strictly after lastMs otherwise always exists within a day
    // or two of the anchor, so this is the all-slots-taken backstop, not a
    // genuinely unreachable line.
    return null;
  }

  // ── NO-INTERVAL, NO-CUSTOM fallback — dailyVideos cap governs (unchanged) ──
  // Legacy/defensive path (the UI always sets custom times OR an interval).
  // Daily limit reached → push to next day at the configured start time.
  if (scheduledTodayCount >= dailyVideos) {
    const nextCal = addDays(calendarDate(lastScheduledAt, timeZone), 1);
    return materialize(nextCal, startH, startM, timeZone);
  }
  // Otherwise: 30 minutes from the last scheduled post.
  return new Date(lastMs + 30 * 60 * 1000);
}
