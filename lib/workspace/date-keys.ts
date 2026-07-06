/** YYYY-MM-DD (UTC) key for a date. */
export function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Ordered UTC day keys from `since` through today (inclusive).
 * Zero-seeds trend series for a continuous x-axis.
 */
export function dayKeysInWindow(since: Date): string[] {
  const keys: string[] = [];
  const now = new Date();
  const cursor = new Date(since);
  cursor.setUTCHours(0, 0, 0, 0);
  while (cursor <= now) {
    keys.push(toDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}
