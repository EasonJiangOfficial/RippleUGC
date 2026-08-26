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

/**
 * Any ISO-ish datetime → the `YYYY-MM-DD` a date field expects; empty/null → "".
 *
 * THE ONE HOME for this slice. It was written four times — once here as
 * `fromDateTimeValue` (the DateTimePicker bridge) and three more times as a
 * private `toDateInputValue` in InvoiceFormModal, CreatorTracker and
 * opportunities-shared. All four were the same `iso.slice(0, 10)`, so a change
 * to what a date value means had to be found in four places.
 *
 * The slice is correct for every shape that reaches it because `YYYY-MM-DD` is
 * the first ten characters of `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM` and
 * `YYYY-MM-DDT00:00:00.000Z` alike. It is a STRING operation, never `new Date`,
 * which is the point: parsing a stored UTC-midnight value and re-formatting it
 * locally is what shows US time zones the previous day.
 */
export function toDateInputValue(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : "";
}
