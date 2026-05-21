/**
 * UTC date helpers.
 *
 * date-fns operates in the runtime's local timezone and has no built-in UTC
 * variants (those live in the separate `@date-fns/utc` package). A handful of
 * call sites need UTC-anchored day boundaries / keys — chart buckets and the
 * daily-refresh counter — so they stay consistent regardless of where the
 * server runs. These small native helpers cover exactly those cases without
 * pulling in another dependency.
 *
 * They are behavior-identical to the previous `dayjs.utc()` usage.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Most recent UTC midnight at or before `d` (UTC `startOf("day")`). */
export function utcStartOfDay(d: Date = new Date()): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
}

/** Last instant of the UTC day containing `d` (UTC `endOf("day")`). */
export function utcEndOfDay(d: Date = new Date()): Date {
  return new Date(utcStartOfDay(d).getTime() + DAY_MS - 1);
}

/** UTC midnight `n` days before `d`'s UTC day. */
export function utcStartOfDayNDaysAgo(n: number, d: Date = new Date()): Date {
  return new Date(utcStartOfDay(d).getTime() - n * DAY_MS);
}

/** `true` if `a` and `b` fall on the same UTC calendar day. */
export function isSameUtcDay(a: Date, b: Date): boolean {
  return utcStartOfDay(a).getTime() === utcStartOfDay(b).getTime();
}

/** UTC `YYYY-MM-DD` key (equivalent to dayjs.utc(d).format("YYYY-MM-DD")). */
export function utcDateKey(d: Date): string {
  return utcStartOfDay(d).toISOString().slice(0, 10);
}

const MONTH_ABBR = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** UTC `MMM D` label (equivalent to dayjs.utc(d).format("MMM D")). */
export function utcShortLabel(d: Date): string {
  return `${MONTH_ABBR[d.getUTCMonth()]} ${d.getUTCDate()}`;
}
