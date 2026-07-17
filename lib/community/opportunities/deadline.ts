/**
 * lib/community/opportunities/deadline.ts — strict `YYYY-MM-DD` → UTC end-of-day
 * instant, with calendar + future validation (plan §2.7 / §6, F11).
 *
 * The UI collects a future-only `YYYY-MM-DD` date. The server:
 *   (a) rejects anything not matching `^\d{4}-\d{2}-\d{2}$`,
 *   (b) rejects a value that does NOT round-trip through `Date` unchanged —
 *       `2026-02-31` normalizes to `2026-03-03`, `2026-13-01` is invalid, etc.
 *       (calendar-invalid dates never reach the DB),
 *   (c) rejects a deadline that is already in the past
 *       (`deadlineDateToInstant(d) <= now`).
 *
 * `deadlineDateToInstant` maps the date to the LAST instant of that UTC day
 * (`T23:59:59.999Z`) so "deadline 2026-05-01" stays live through all of May 1st
 * UTC. There is NO per-user timezone in v1 (documented CONCERN, plan §11).
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The inclusive UTC end-of-day instant for a `YYYY-MM-DD` date string. */
export function deadlineDateToInstant(dateStr: string): Date {
  return new Date(`${dateStr}T23:59:59.999Z`);
}

/**
 * True when `dateStr` is a real calendar date in strict `YYYY-MM-DD` form (no
 * normalization). `2026-02-31` / `2026-13-01` / `2026-1-1` / `2026/01/01` all
 * fail. Timezone-safe: parsed AND re-serialized in UTC.
 */
export function isStrictCalendarDate(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  // Round-trip: a value that shifted (Feb-31 → Mar-03) is calendar-invalid.
  return parsed.toISOString().slice(0, 10) === dateStr;
}

/**
 * True when `dateStr` is a strict calendar date AND its end-of-day instant is
 * strictly in the future relative to `now`. Used by the zod refine on create /
 * edit; editing to a future date un-expires a derived-expired OPEN row.
 */
export function isValidFutureDeadline(
  dateStr: string,
  now: Date = new Date(),
): boolean {
  if (!isStrictCalendarDate(dateStr)) return false;
  return deadlineDateToInstant(dateStr).getTime() > now.getTime();
}
