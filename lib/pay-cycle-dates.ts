/**
 * Pay-cycle window helpers shared by the brand UI (end-date prefill +
 * client-side validation) and the pay-cycles API (server-side validation).
 *
 * A cycle's window ALWAYS lives on the PayCycle row itself (periodStart /
 * periodEnd) — every downstream consumer (entries calc, close/payout,
 * overview ranges, CSV export) reads the row, never the cadence label.
 * These helpers only:
 *   1. derive the DEFAULT end date for a preset cadence when creating a
 *      cycle (a prefill the brand can still edit, matching the existing
 *      manual-creation behavior), and
 *   2. cap the length of a CUSTOM cycle so a fat-fingered date cannot
 *      create a multi-year cycle.
 *
 * CUSTOM recurrence decision (v1): a custom cycle is ONE-OFF. Auto-rollover
 * (autoCreatePayCycles) is driven by Campaign.payCycleFrequency, which
 * deliberately does NOT accept CUSTOM — so when a custom cycle closes, the
 * brand creates the next one by hand. Preset cadences keep their existing
 * recurrence behavior untouched (autoCreatePayCycles also `continue`s on any
 * unknown frequency, so a stray CUSTOM value can never roll over).
 */
import { addDays, addMonths, addWeeks, format, isValid, parseISO } from "date-fns";

/** Frequency values accepted when creating a PayCycle row. */
export type PayCycleCreateFrequency =
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "CUSTOM";

export type PresetPayCycleFrequency = Exclude<
  PayCycleCreateFrequency,
  "CUSTOM"
>;

/**
 * Frequencies that auto-rollover (autoCreatePayCycles). DAYS_OF_MONTH is a
 * campaign-level recurring cadence that pays on a brand-chosen set of
 * days-of-month (e.g. [10, 20, 30]) — it is NOT a manual per-cycle create
 * frequency, so it lives here rather than in PayCycleCreateFrequency. The
 * window between consecutive pay dates is one cycle; days past the month length
 * clamp to the last day (Feb has no 30th → the 28th/29th).
 */
export type AutoPayCycleFrequency = PresetPayCycleFrequency | "DAYS_OF_MONTH";

/** Valid day-of-month anchor range for DAYS_OF_MONTH. 31 clamps down in shorter
 *  months, so any 1-31 is accepted (unlike the single MONTHLY anchor, capped at
 *  28 to avoid clamping ambiguity for a lone anchor). */
export const ANCHOR_DAY_MIN = 1;
export const ANCHOR_DAY_MAX = 31;
/** Defensive cap on how many pay days per month a brand can configure. */
export const MAX_ANCHOR_DAYS = 31;

/**
 * Sanitize a raw day-of-month anchor list: integers in [1, 31], deduped,
 * ascending. Returns [] when nothing valid — callers treat empty as "no
 * DAYS_OF_MONTH schedule configured".
 */
export function sanitizeAnchorDays(days: unknown): number[] {
  if (!Array.isArray(days)) return [];
  const set = new Set<number>();
  for (const raw of days) {
    const n = typeof raw === "number" ? Math.trunc(raw) : NaN;
    if (Number.isFinite(n) && n >= ANCHOR_DAY_MIN && n <= ANCHOR_DAY_MAX) {
      set.add(n);
    }
  }
  return [...set].sort((a, b) => a - b).slice(0, MAX_ANCHOR_DAYS);
}

/**
 * Hard cap on a CUSTOM cycle's length, in days. Presets are NOT capped —
 * their creation behavior is unchanged from before custom cycles existed.
 */
export const CUSTOM_CYCLE_MAX_DAYS = 92;

export function isPresetFrequency(
  frequency: PayCycleCreateFrequency,
): frequency is PresetPayCycleFrequency {
  return frequency !== "CUSTOM";
}

/**
 * Default end date (yyyy-MM-dd) for a preset cadence starting at `startYmd`
 * (also yyyy-MM-dd). Returns null when the start string is not a valid date.
 *
 * MONTHLY clamps end-of-month the same way the auto-rollover's UTC month-add
 * does (Jan 31 + 1 month = Feb 28/29, never Mar 2/3) — date-fns `addMonths`
 * performs that clamp. Everything here stays in plain calendar dates, so
 * there is no timezone drift between the prefill and what the brand sees in
 * the date inputs.
 */
export function presetCycleEndYmd(
  startYmd: string,
  frequency: PresetPayCycleFrequency,
): string | null {
  const start = parseISO(startYmd);
  if (!isValid(start)) return null;

  const end =
    frequency === "WEEKLY"
      ? addDays(start, 7)
      : frequency === "BIWEEKLY"
        ? addDays(start, 14)
        : addMonths(start, 1);

  return format(end, "yyyy-MM-dd");
}

/**
 * True when a CUSTOM window exceeds CUSTOM_CYCLE_MAX_DAYS. Pure millisecond
 * arithmetic — timezone-proof and exact: a window of exactly the cap is
 * allowed, one millisecond past it is rejected.
 */
export function customCycleTooLong(start: Date, end: Date): boolean {
  const lengthMs = end.getTime() - start.getTime();
  return lengthMs > CUSTOM_CYCLE_MAX_DAYS * 24 * 60 * 60 * 1000;
}

// ─── Auto-cycle anchor math (autoCreatePayCycles) ────────────────────────────
//
// Anchors pin auto-created cycles to calendar boundaries (all UTC):
//   MONTHLY          → payCycleAnchorDay, day-of-month 1-28 the cycle starts.
//   WEEKLY/BIWEEKLY  → payCycleAnchorWeekday, getUTCDay 0-6 the cycle starts.
// A null anchor keeps the legacy rolling behavior: the next cycle starts
// exactly at the previous cycle's periodEnd and runs one full period.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Valid MONTHLY anchor range. 28 is the cap so the day exists in EVERY month
 *  (February included) — no end-of-month clamping ambiguity can arise. */
export const MONTHLY_ANCHOR_MIN_DAY = 1;
export const MONTHLY_ANCHOR_MAX_DAY = 28;

/** Default anchors shown by the settings UI: 1st of the month / Monday. */
export const DEFAULT_MONTHLY_ANCHOR_DAY = 1;
export const DEFAULT_ANCHOR_WEEKDAY = 1; // getUTCDay 1 = Monday

/** Clamp a monthly anchor to 1-28 (defensive — the API validates too). */
export function clampMonthlyAnchorDay(day: number): number {
  if (!Number.isFinite(day)) return DEFAULT_MONTHLY_ANCHOR_DAY;
  return Math.min(
    MONTHLY_ANCHOR_MAX_DAY,
    Math.max(MONTHLY_ANCHOR_MIN_DAY, Math.trunc(day)),
  );
}

/** Clamp a weekday anchor to 0-6 (defensive — the API validates too). */
export function clampAnchorWeekday(weekday: number): number {
  if (!Number.isFinite(weekday)) return DEFAULT_ANCHOR_WEEKDAY;
  const w = Math.trunc(weekday);
  return w >= 0 && w <= 6 ? w : DEFAULT_ANCHOR_WEEKDAY;
}

/**
 * Add exactly one calendar month to `from`, entirely in UTC, with end-of-month
 * clamping (Jan 31 + 1 month = Feb 28/29, never Mar 2/3). Preserves the
 * original time-of-day so the exclusive-upper-bound boundary contract of
 * calculatePayCycleEntries is unchanged. Used by the legacy (null-anchor)
 * MONTHLY rollover; anchored cycles use day-1-to-28 boundaries that exist in
 * every month and never need clamping.
 */
export function addUtcMonth(from: Date): Date {
  const year = from.getUTCFullYear();
  const month = from.getUTCMonth();
  const day = from.getUTCDate();

  const targetYear = month === 11 ? year + 1 : year;
  const targetMonth = (month + 1) % 12;

  // Day 0 of (targetMonth + 1) is the last day of targetMonth — its UTC date
  // gives the number of days in the target month, so we never overflow.
  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds(),
    ),
  );
}

/** Latest UTC midnight on `day`-of-month at or before `at` (day must be 1-28). */
function monthlyBoundaryAtOrBefore(at: Date, day: number): Date {
  const sameMonth = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), day),
  );
  if (sameMonth <= at) return sameMonth;
  // Date.UTC handles month -1 (rolls into December of the previous year).
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, day));
}

/** Earliest UTC midnight on `day`-of-month strictly after `at` (day 1-28). */
function monthlyBoundaryAfter(at: Date, day: number): Date {
  const sameMonth = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), day),
  );
  if (sameMonth > at) return sameMonth;
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, day));
}

/** Latest UTC midnight falling on `weekday` (getUTCDay 0-6) at or before `at`. */
function weekdayBoundaryAtOrBefore(at: Date, weekday: number): Date {
  const midnight = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
  const diff = (midnight.getUTCDay() - weekday + 7) % 7;
  return new Date(midnight.getTime() - diff * DAY_MS);
}

/** Earliest UTC midnight falling on `weekday` strictly after `at`. */
function weekdayBoundaryAfter(at: Date, weekday: number): Date {
  return new Date(
    weekdayBoundaryAtOrBefore(at, weekday).getTime() + 7 * DAY_MS,
  );
}

/** Days in the UTC month (year, monthIndex 0-11). */
function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/**
 * The actual UTC-midnight pay dates for `days` within (year, month), each
 * CLAMPED to the month length and deduped + ascending. E.g. [10, 20, 30] in
 * Feb 2026 → midnights on the 10th, 20th, 28th. `days` must be pre-sanitized
 * (non-empty, 1-31).
 */
function monthlyPaydates(year: number, month: number, days: number[]): Date[] {
  const dim = daysInUtcMonth(year, month);
  const clamped = new Set<number>();
  for (const d of days) clamped.add(Math.min(d, dim));
  return [...clamped]
    .sort((a, b) => a - b)
    .map((d) => new Date(Date.UTC(year, month, d)));
}

/** Latest pay date (UTC midnight on one of `days`, clamped) at or before `at`. */
function daysOfMonthBoundaryAtOrBefore(at: Date, days: number[]): Date {
  let year = at.getUTCFullYear();
  let month = at.getUTCMonth();
  // At most two months back: every month yields ≥1 paydate, so if none in the
  // current month is ≤ at, the previous month's last paydate is the answer.
  for (let i = 0; i < 2; i++) {
    const dates = monthlyPaydates(year, month, days);
    for (let j = dates.length - 1; j >= 0; j--) {
      if (dates[j].getTime() <= at.getTime()) return dates[j];
    }
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
  }
  const dates = monthlyPaydates(year, month, days);
  return dates[dates.length - 1];
}

/** Earliest pay date (UTC midnight on one of `days`, clamped) strictly after `at`. */
function daysOfMonthBoundaryAfter(at: Date, days: number[]): Date {
  let year = at.getUTCFullYear();
  let month = at.getUTCMonth();
  for (let i = 0; i < 2; i++) {
    const dates = monthlyPaydates(year, month, days);
    for (const d of dates) {
      if (d.getTime() > at.getTime()) return d;
    }
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }
  return monthlyPaydates(year, month, days)[0];
}

export interface AutoCycleWindow {
  periodStart: Date;
  periodEnd: Date;
}

/**
 * UTC start-of-day. First auto cycles with NO prior cycle and NO anchor must
 * derive periodStart deterministically from the calendar (not from `now`'s
 * exact millisecond): two concurrent executors then compute an IDENTICAL
 * periodStart, so the [campaignId, periodStart] unique constraint turns the
 * race into a P2002 skip instead of two overlapping open cycles.
 */
export function utcDayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/**
 * Compute the window for the next auto-created pay cycle. Pure UTC math —
 * fully unit-testable, no I/O.
 *
 * Caller contract: only call when no existing cycle extends past `now`
 * (i.e. `lastEnd` is the campaign's MAX periodEnd across ALL cycles, manual
 * and CUSTOM included, and `lastEnd <= now`). Under that contract the
 * returned window can never overlap an existing cycle: periodStart is always
 * >= lastEnd, and the exclusive upper bound (`lt: periodEnd` in
 * calculatePayCycleEntries) makes touching boundaries overlap-free.
 *
 * Anchor semantics (anchor set):
 *  - periodStart = max(lastEnd, latest anchor boundary at or before now).
 *    Steady state (lastEnd lands exactly on a boundary) is gapless; a manual
 *    cycle that ended mid-period produces a SHORT alignment stub that ends at
 *    the next anchor boundary; if the campaign had no cycle covering the
 *    current anchor period (frequency just enabled, or the worker was down
 *    for over a period), coverage starts at the CURRENT anchor boundary —
 *    auto-creation never backfills older periods.
 *  - periodEnd = the next anchor boundary after periodStart (BIWEEKLY: a full
 *    14 days when periodStart is anchor-aligned, otherwise the stub aligns to
 *    the next anchor weekday and 14-day blocks run from there).
 *  - The returned window always covers `now` (periodStart <= now < periodEnd),
 *    so a same-day re-run finds lastEnd > now and creates nothing: idempotent.
 *
 * Legacy semantics (anchor null): periodStart = lastEnd ?? now, periodEnd =
 * periodStart + one period — byte-for-byte the pre-anchor behavior.
 */
// ─── Display label (client-side rendering) ───────────────────────────────────

const UTC_MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** "MMM d" from a Date's UTC calendar fields, e.g. "Jul 9". */
function utcMonthDay(d: Date): string {
  return `${UTC_MONTH_ABBR[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "MMM d, yyyy" from a Date's UTC calendar fields, e.g. "Jul 9, 2026". */
function utcMonthDayYear(d: Date): string {
  return `${utcMonthDay(d)}, ${d.getUTCFullYear()}`;
}

function sameUtcCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

/**
 * Format a pay-cycle window for display, entirely in UTC and independent of
 * the viewer's local timezone.
 *
 * periodStart/periodEnd are UTC-midnight ISO instants. This renders BOTH
 * boundaries LITERALLY — periodStart's UTC calendar date to periodEnd's UTC
 * calendar date — the same convention already used by the app's other two
 * UTC-safe pay-cycle displays (`formatCycleRange` in
 * app/brand/payments/page.tsx and `fmtCycleLabel` in
 * app/brand/dashboard/BrandOverviewSection.tsx), and the convention that
 * matches how a brand actually talks about a cycle's boundary dates (e.g. a
 * DAYS_OF_MONTH cycle anchored on the 30th/10th reads "Jun 30 to Jul 10" —
 * even though `calculatePayCycleEntries` treats periodEnd as an EXCLUSIVE
 * upper bound internally, `lt: periodEnd`, for the payout math itself; that
 * exclusivity is a payout-calculation detail, not part of the boundary-date
 * display convention).
 *
 * The ONLY defect this fixes is the local-timezone rendering bug: date-fns
 * `format(new Date(iso))` (or any un-timezoned Date/Intl call) renders a
 * UTC-midnight instant in the browser's LOCAL timezone, so a viewer west of
 * UTC (e.g. PDT, UTC-7) saw both boundaries shifted back a calendar day —
 * periodStart 2026-06-30T00:00:00Z / periodEnd 2026-07-10T00:00:00Z showed
 * "Jun 29 to Jul 9" instead of the correct "Jun 30 to Jul 10". This helper
 * reads only `getUTC*` fields — never the local-timezone `Date`
 * constructor, `toLocaleDateString` without an explicit `timeZone`, or a
 * locale-formatting library operating in local time — so the result is
 * identical regardless of the viewer's (or test runner's) TZ, with no new
 * dependency (no date-fns-tz needed).
 *
 * Degenerate case: if periodStart and periodEnd literally fall on the same
 * UTC calendar day, the label collapses to one date, e.g. "Jul 1, 2026",
 * rather than repeating it ("Jul 1 to Jul 1, 2026").
 *
 * A window that crosses a year boundary shows the year on BOTH ends, e.g.
 * "Dec 26, 2025 to Jan 6, 2026"; otherwise the year appears once, at the end.
 */
export function formatPayCycleWindow(
  periodStartIso: string,
  periodEndIso: string,
): string {
  const start = new Date(periodStartIso);
  const end = new Date(periodEndIso);

  if (sameUtcCalendarDay(start, end)) {
    return utcMonthDayYear(end);
  }

  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const startLabel = sameYear ? utcMonthDay(start) : utcMonthDayYear(start);
  return `${startLabel} to ${utcMonthDayYear(end)}`;
}

export function nextAutoCycleWindow(params: {
  frequency: AutoPayCycleFrequency;
  /** MAX periodEnd across ALL of the campaign's cycles; null = no cycles. */
  lastEnd: Date | null;
  now: Date;
  /** MONTHLY anchor day-of-month (1-28); ignored for WEEKLY/BIWEEKLY. */
  anchorDay: number | null;
  /** WEEKLY/BIWEEKLY anchor weekday (getUTCDay 0-6); ignored for MONTHLY. */
  anchorWeekday: number | null;
  /** DAYS_OF_MONTH pay days (1-31); ignored for other frequencies. */
  anchorDays?: number[] | null;
}): AutoCycleWindow {
  const { frequency, lastEnd, now } = params;

  if (frequency === "DAYS_OF_MONTH") {
    const days = sanitizeAnchorDays(params.anchorDays);
    if (days.length === 0) {
      // Misconfigured (no valid days) — fall back to a one-month rolling window
      // so the campaign still produces a cycle rather than silently stalling.
      const periodStart = lastEnd ?? utcDayStart(now);
      return { periodStart, periodEnd: addUtcMonth(periodStart) };
    }
    const boundary = daysOfMonthBoundaryAtOrBefore(now, days);
    const periodStart = lastEnd && lastEnd > boundary ? lastEnd : boundary;
    return {
      periodStart,
      periodEnd: daysOfMonthBoundaryAfter(periodStart, days),
    };
  }

  if (frequency === "MONTHLY") {
    if (params.anchorDay == null) {
      // lastEnd is deterministic; a first-ever cycle truncates to the UTC
      // day boundary so concurrent runs agree on periodStart (see
      // utcDayStart) while preserving legacy rolling behavior thereafter.
      const periodStart = lastEnd ?? utcDayStart(now);
      return { periodStart, periodEnd: addUtcMonth(periodStart) };
    }
    const day = clampMonthlyAnchorDay(params.anchorDay);
    const boundary = monthlyBoundaryAtOrBefore(now, day);
    const periodStart = lastEnd && lastEnd > boundary ? lastEnd : boundary;
    return { periodStart, periodEnd: monthlyBoundaryAfter(periodStart, day) };
  }

  const weeks = frequency === "BIWEEKLY" ? 2 : 1;
  if (params.anchorWeekday == null) {
    // Same determinism rule as the monthly null-anchor first run.
    const periodStart = lastEnd ?? utcDayStart(now);
    return { periodStart, periodEnd: addWeeks(periodStart, weeks) };
  }
  const weekday = clampAnchorWeekday(params.anchorWeekday);
  const boundary = weekdayBoundaryAtOrBefore(now, weekday);
  const periodStart = lastEnd && lastEnd > boundary ? lastEnd : boundary;
  // An anchor-aligned start (an anchor-weekday UTC midnight) runs the full
  // 7/14 days; a misaligned start (stub after a manual cycle) ends at the
  // next anchor weekday so subsequent cycles are aligned.
  const aligned =
    periodStart.getTime() ===
    weekdayBoundaryAtOrBefore(periodStart, weekday).getTime();
  const periodEnd = aligned
    ? new Date(periodStart.getTime() + weeks * 7 * DAY_MS)
    : weekdayBoundaryAfter(periodStart, weekday);
  return { periodStart, periodEnd };
}
