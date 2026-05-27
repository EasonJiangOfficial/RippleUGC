/**
 * Pure date-arithmetic helpers used by the scheduler calendar UI
 * (components/ui/DateTimePicker.tsx).
 *
 * Extracted from the component so the calendar grid logic can be unit
 * tested in isolation. Each function is timezone-aware in the sense that
 * it operates on the host's LOCAL calendar — never UTC — so dragging a
 * `Date` through `setHours(0,0,0,0)` (mutates) or `new Date(isoStr)`
 * (UTC-parses date-only strings) cannot accidentally shift a day back or
 * forward.
 *
 * The week-start is hard-coded to Sunday (0) here to match the WEEKDAYS
 * labels rendered by the picker. If we ever localise the week start we'll
 * pass it in explicitly.
 */
import {
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  isSameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";

/** Always Sunday — matches WEEKDAYS = ["Sun", "Mon", ...] in the picker. */
export const WEEK_STARTS_ON = 0 as const;

/**
 * Build the 6-row × 7-column grid of dates rendered by the calendar view
 * for `viewMonth`. The grid starts on the Sunday on or before the first
 * day of the month and ends on the Saturday on or after the last day —
 * so the previous and next month's edges fill the corners.
 *
 * Each returned Date is at LOCAL midnight, which means
 * `date.getFullYear() / getMonth() / getDate()` are safe to read without
 * worrying about a UTC offset shifting the day.
 */
export function buildCalendarGrid(viewMonth: Date): Date[] {
  const monthStart = startOfMonth(viewMonth);
  const monthEnd = endOfMonth(viewMonth);
  const gridStart = startOfWeek(monthStart, { weekStartsOn: WEEK_STARTS_ON });
  const gridEnd = endOfWeek(monthEnd, { weekStartsOn: WEEK_STARTS_ON });
  return eachDayOfInterval({ start: gridStart, end: gridEnd });
}

/**
 * Returns true iff `day` falls on the same local calendar day as `now`.
 *
 * We use date-fns `isSameDay` (which compares local Y/M/D) instead of
 * `isToday`, because `isToday` reads from the host clock — which makes
 * it impossible to inject a fixed "now" in tests. By taking `now` as an
 * argument the caller is free to pass `new Date()` in production or a
 * fixed date in tests.
 */
export function isTodayCell(day: Date, now: Date): boolean {
  return isSameDay(day, now);
}

/**
 * Returns true iff `day` is strictly before `now`'s calendar day. Used
 * to dim past dates in the picker.
 *
 * Both sides are normalised to local midnight via `startOfDay` so the
 * comparison is at day granularity — a `day` at any time on `now`'s
 * date is NOT past. This is the safe replacement for the older inline
 *
 *     const todayStart = new Date();
 *     todayStart.setHours(0, 0, 0, 0);
 *     const dayStart  = new Date(d.getFullYear(), d.getMonth(), d.getDate());
 *     isBefore(dayStart, todayStart);
 *
 * pattern, which mutates the `new Date()` it created.
 */
export function isPastDay(day: Date, now: Date): boolean {
  return startOfDay(day).getTime() < startOfDay(now).getTime();
}

/**
 * Returns true iff `day` is strictly after `bound`'s calendar day.
 * Symmetric to `isPastDay` — used for `max` clamping.
 */
export function isAfterDay(day: Date, bound: Date): boolean {
  return startOfDay(day).getTime() > startOfDay(bound).getTime();
}

/**
 * Returns true iff `day` is strictly before `bound`'s calendar day.
 * Used for `min` clamping in the picker.
 */
export function isBeforeDay(day: Date, bound: Date): boolean {
  return startOfDay(day).getTime() < startOfDay(bound).getTime();
}

/**
 * Parse a datetime-local string (`YYYY-MM-DDTHH:MM` / `YYYY-MM-DD`) as
 * LOCAL time. The plain `new Date(value)` constructor treats a bare
 * `YYYY-MM-DD` string as UTC midnight, which rolls back to the previous
 * calendar day in any negative-offset locale (e.g. US time zones) — the
 * likely culprit behind the "calendar starts on the day before today"
 * report. By parsing the parts manually when the value matches the
 * local-format shape we anchor the result in LOCAL time. ISO strings
 * with explicit `Z` or offset still fall through to the Date constructor,
 * which respects the offset.
 *
 * Returns null for empty / unparseable input.
 */
export function parseDatetimeLocal(value: string): Date | null {
  if (!value) return null;
  const localMatch = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (localMatch) {
    const [, y, m, day, hh, mm, ss] = localMatch;
    const d = new Date(
      parseInt(y, 10),
      parseInt(m, 10) - 1,
      parseInt(day, 10),
      hh ? parseInt(hh, 10) : 0,
      mm ? parseInt(mm, 10) : 0,
      ss ? parseInt(ss, 10) : 0,
      0,
    );
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}
