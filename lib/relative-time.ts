import { formatDistanceToNow } from "date-fns";

/**
 * Human-readable "time ago" string (e.g. "2 days ago", "5 minutes ago").
 *
 * Replaces dayjs's `.fromNow()` after the date-fns standardization
 * (audit P2-10). Accepts a Date, an ISO string, or a millisecond timestamp —
 * dayjs accepted all three; date-fns needs a Date, so we normalize here.
 *
 * Returns an empty string for a null/invalid input rather than throwing, so
 * UI call sites stay simple.
 */
export function timeAgo(value: Date | string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return formatDistanceToNow(date, { addSuffix: true });
}
