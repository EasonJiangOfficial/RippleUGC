/** Organization-triggered refresh window; independent of the pay freeze. */
export function orgViewRefreshCutoff(now = new Date()): Date {
  return new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
}
