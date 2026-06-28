/**
 * Pure helpers for date-only (`YYYY-MM-DD`) fields that bridge to the planner's
 * DateTimePicker (`YYYY-MM-DDTHH:MM`). Kept React-free so they're unit-testable
 * without importing the (heavy, portal/animation) picker.
 */

/**
 * Today as a LOCAL `YYYY-MM-DD` string — exactly what a native date input shows
 * for "today". Built from local getFullYear/Month/Date (NOT toISOString, which
 * shifts to UTC and would show the wrong day in US time zones).
 */
export function todayLocalISODate(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** `YYYY-MM-DD` → DateTimePicker value (`YYYY-MM-DDT00:00`); "" stays "". */
export function toDateTimeValue(dateOnly: string): string {
  return dateOnly ? `${dateOnly}T00:00` : "";
}

/** DateTimePicker value → the `YYYY-MM-DD` date part; "" stays "". */
export function fromDateTimeValue(value: string): string {
  return value ? value.slice(0, 10) : "";
}
