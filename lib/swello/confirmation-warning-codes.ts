const CODES = new Set(["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"]);
export function isConfirmationWarningCode(value: unknown): value is string {
  return typeof value === "string" && CODES.has(value);
}
/** Safe data only, never permission to schedule or retry. */
export function normalizeConfirmationWarningCodes(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32 || !value.every(isConfirmationWarningCode)) return null;
  return [...new Set(value as string[])].sort();
}
