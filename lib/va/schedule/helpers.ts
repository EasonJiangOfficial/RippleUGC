/**
 * lib/va/schedule/helpers.ts
 *
 * PURE helpers for the VA posting scheduler (§2 of ultra-workflow-v2.md).
 * Zero I/O: no Prisma, no worker, no React, no Redis. Everything here operates
 * on plain typed inputs and returns new values — inputs are never mutated — so
 * the whole module is unit-testable with no side effects.
 *
 * Timezone math copies the DST-correct two-pass IANA pattern from
 * `lib/drive/schedule-time.ts` (rail §8b.B.11 mandates copying it rather than
 * hand-rolling UTC offsets). `date-fns-tz` is not a dependency; the project
 * ships `date-fns` v4 only, and the tz rail is an `Intl.DateTimeFormat` offset
 * computation, so no new dependency is added (project stack-minimization rule).
 */

// ─── Shared types ───────────────────────────────────────────────────────────

/** A break window inside a VA's shift, in minutes-from-local-midnight. */
export interface ShiftBreak {
  /** Inclusive start, minutes from local midnight. */
  readonly startMin: number;
  /** Exclusive end, minutes from local midnight. */
  readonly endMin: number;
}

/**
 * One human VA's shift definition. All `*Min` fields are minutes-from-midnight
 * in the VA's LOCAL IANA timezone.
 */
export interface VaShiftProfile {
  /** IANA zone, e.g. "America/Los_Angeles". */
  readonly timezone: string;
  /** Shift start, minutes from local midnight (e.g. 12:00 → 720). */
  readonly shiftStartMin: number;
  /** Shift end, minutes from local midnight (e.g. 20:00 → 1200). */
  readonly shiftEndMin: number;
  /** Breaks (lunch, etc.) within the shift. */
  readonly breaks: readonly ShiftBreak[];
  /** Minimum stagger between any two of this VA's warmups, minutes. */
  readonly vaMinGapMin: number;
  /** Pre-post warmup lead, minutes (block starts at T − warmupPreMin). */
  readonly warmupPreMin: number;
  /** Post-post engage tail, minutes (block ends at T + warmupPostMin). */
  readonly warmupPostMin: number;
}

/** One brand campaign's per-day posting requirement. */
export interface CampaignSlot {
  readonly campaignId: string;
  readonly creatorId: string;
  /** Videos to post for this campaign today. */
  readonly dailyVideos: number;
  /** Consecutive-post interval for this campaign, minutes. */
  readonly intervalMin: number;
  /** Stable key for the connected account (same-account-gap enforcement). */
  readonly accountKey: string;
}

/** The slot template produced for one campaign on one day. */
export interface CampaignDayGrid {
  readonly campaignId: string;
  /** UTC instants, ascending. */
  readonly slots: Date[];
}

/** Result of the pre-flight capacity guard. */
export interface CapacityReport {
  readonly ok: boolean;
  readonly usableMinutes: number;
  readonly requiredMinutes: number;
}

// ─── Constants (§2.2) ────────────────────────────────────────────────────────

/** Warmup-load stagger across ALL of a VA's work, minutes. */
export const VA_MIN_GAP = 15;
/** Platform anti-spam floor between posts to the same account, minutes. */
export const SAME_ACCOUNT_GAP = 120;
/** Warmup pre-lead, minutes (block [T−WARMUP_PRE, T+WARMUP_POST]). */
export const WARMUP_PRE = 10;
/** Warmup post-tail, minutes. */
export const WARMUP_POST = 5;
/** Default per-campaign consecutive-post interval, minutes. */
export const DEFAULT_INTERVAL = 120;
/** Minimum lead (minutes) a slot must clear beyond `now` to be fillable. */
export const PUBLISH_BUFFER_MIN = 5;
/** Anti-fingerprint jitter bound, minutes (±). */
export const JITTER_MAX_MIN = 3;
/** Break-collision push step, minutes. */
const PUSH_STEP_MIN = 5;
/** Safety cap on day rollovers when placing overflow slots. */
const MAX_OVERFLOW_DAYS = 14;

const MS_PER_MIN = 60_000;
const MINUTES_PER_DAY = 1440;

// ─── Calendar / timezone helpers (copied two-pass IANA pattern) ──────────────

/** A wall-clock calendar date (1-based month). */
export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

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

/**
 * Convert a wall-clock time in `timeZone` to the absolute UTC instant.
 * Two-pass so DST boundaries resolve correctly (rail §8b.B.11 / §2.4).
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
  return new Date(utc);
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

// ─── Shift window ────────────────────────────────────────────────────────────

/** The normalized, validated usable shift window for a given day. */
export interface UsableWindow {
  readonly cal: CalendarDate;
  readonly startMin: number;
  readonly endMin: number;
  /** Breaks sorted ascending by startMin, clamped to the shift. */
  readonly breaks: readonly ShiftBreak[];
}

/**
 * Validate a profile + date and produce the usable window (shift minus breaks
 * are represented as the [start,end] plus the break list — break subtraction
 * for capacity is done in `capacityGuard`; slot placement uses `skipBreaks`).
 */
export function usableWindow(
  profile: VaShiftProfile,
  dateISO: string,
): UsableWindow {
  const cal = parseDateISO(dateISO);
  const { shiftStartMin, shiftEndMin } = profile;
  if (
    !Number.isInteger(shiftStartMin) ||
    !Number.isInteger(shiftEndMin) ||
    shiftStartMin < 0 ||
    shiftEndMin > MINUTES_PER_DAY ||
    shiftStartMin >= shiftEndMin
  ) {
    throw new Error(
      `Invalid shift window: start=${shiftStartMin} end=${shiftEndMin}`,
    );
  }
  if (profile.vaMinGapMin <= 0) {
    throw new Error(`vaMinGapMin must be > 0 (got ${profile.vaMinGapMin})`);
  }
  const breaks = [...profile.breaks]
    .filter((b) => b.endMin > b.startMin)
    .map((b) => ({
      startMin: Math.max(b.startMin, shiftStartMin),
      endMin: Math.min(b.endMin, shiftEndMin),
    }))
    .filter((b) => b.endMin > b.startMin)
    .sort((a, b) => a.startMin - b.startMin);
  return { cal, startMin: shiftStartMin, endMin: shiftEndMin, breaks };
}

/** Is `min` inside any break? Returns the covering break's end, else null. */
function breakEndCovering(
  min: number,
  breaks: readonly ShiftBreak[],
): number | null {
  for (const b of breaks) {
    if (min >= b.startMin && min < b.endMin) return b.endMin;
  }
  return null;
}

/**
 * Resolve a candidate local minute against breaks and already-placed neighbors.
 *
 * - A minute landing inside a break is pushed to that break's end.
 * - Then, while it is within `gapMin` of any neighbor (or lands back inside a
 *   break), it is pushed forward in `PUSH_STEP_MIN` steps until clear.
 *
 * `placedSameDayMins` is the set of local minutes already placed for the SAME
 * day across ALL of the VA's campaigns (the global stagger constraint). Inputs
 * are not mutated. The returned value may exceed the shift end — the caller
 * treats that as overflow.
 */
export function skipBreaks(
  candidateMin: number,
  breaks: readonly ShiftBreak[],
  placedSameDayMins: readonly number[],
  gapMin: number,
): number {
  let min = candidateMin;
  const bEnd = breakEndCovering(min, breaks);
  if (bEnd !== null) min = bEnd;

  // Guarded loop: each iteration strictly increases `min`, so it terminates.
  for (let guard = 0; guard < 10_000; guard += 1) {
    const inBreak = breakEndCovering(min, breaks);
    if (inBreak !== null) {
      min = inBreak;
      continue;
    }
    const collides = placedSameDayMins.some(
      (p) => Math.abs(min - p) < gapMin,
    );
    if (!collides) return min;
    min += PUSH_STEP_MIN;
  }
  return min;
}

// ─── Jitter ──────────────────────────────────────────────────────────────────

/** Deterministic 32-bit djb2 hash of a string (stable across runs). */
function djb2(input: string): number {
  let h = 5381;
  for (let i = 0; i < input.length; i += 1) {
    h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

/**
 * Deterministic per-video jitter in whole minutes within [−maxMin, +maxMin].
 * The same `videoId` always yields the same jitter (anti-fingerprint spread
 * that is stable across replays). Default bound ±3 min (§2.2).
 */
export function jitter(videoId: string, maxMin: number = JITTER_MAX_MIN): number {
  const span = maxMin * 2 + 1; // e.g. maxMin=3 → 7 buckets [-3..+3]
  return (djb2(videoId) % span) - maxMin;
}

// ─── Capacity guard (§2.2) ────────────────────────────────────────────────────

/**
 * Pre-flight capacity check: does the VA's shift (minus breaks) have enough
 * usable minutes to cover every campaign's warmup load at the min-gap floor?
 *
 * usableMinutes = shift length − Σ break durations (breaks clamped to shift).
 * requiredMinutes = Σ dailyVideos × vaMinGapMin.
 */
export function capacityGuard(
  profile: VaShiftProfile,
  campaigns: readonly CampaignSlot[],
): CapacityReport {
  const shiftStart = profile.shiftStartMin;
  const shiftEnd = profile.shiftEndMin;
  const shiftLen = Math.max(0, shiftEnd - shiftStart);
  const breakMinutes = profile.breaks.reduce((sum, b) => {
    const start = Math.max(b.startMin, shiftStart);
    const end = Math.min(b.endMin, shiftEnd);
    return sum + Math.max(0, end - start);
  }, 0);
  const usableMinutes = Math.max(0, shiftLen - breakMinutes);
  const requiredMinutes = campaigns.reduce(
    (sum, c) => sum + Math.max(0, c.dailyVideos) * profile.vaMinGapMin,
    0,
  );
  return {
    ok: requiredMinutes <= usableMinutes,
    usableMinutes,
    requiredMinutes,
  };
}

// ─── Small shared utilities (used by the two algorithm files) ────────────────

export { MS_PER_MIN, MINUTES_PER_DAY, MAX_OVERFLOW_DAYS };
