/**
 * Pure helpers for time-only (`HH:MM`) fields that bridge to the planner's
 * DateTimePicker (`YYYY-MM-DDTHH:MM`). Kept React-free so they're unit-testable
 * without importing the (heavy, portal/animation) picker — the same split
 * `lib/date-only.ts` makes for the date-only side.
 *
 * The date half of the bridged value is a PRIVATE ANCHOR, never a value: a
 * shift start, an auto-post slot and a weekly meeting time are recurring
 * wall-clock times with no day attached. The anchor is fixed rather than
 * "today" so a value cannot change under an open popover at midnight.
 */

/** The day a time-only value hangs off. Arbitrary, fixed, never shown. */
export const TIME_ONLY_ANCHOR_DAY = "2000-01-01";

/** `HH:MM` → DateTimePicker value (`2000-01-01THH:MM`); "" stays "". */
export function toDateTimeValue(timeOnly: string): string {
  return timeOnly ? `${TIME_ONLY_ANCHOR_DAY}T${timeOnly}` : "";
}

/**
 * DateTimePicker value → the `HH:MM` a time field expects; "" stays "".
 *
 * Takes the LAST five characters rather than slicing from index 11, so a value
 * carrying seconds (`...T09:00:00`) still returns `09:00` instead of `09:00:`.
 */
export function toTimeInputValue(value: string | null | undefined): string {
  if (!value) return "";
  const t = value.indexOf("T");
  return t === -1 ? value.slice(0, 5) : value.slice(t + 1, t + 6);
}
