const CODES = new Set(["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"]);
export function isConfirmationWarningCode(value: unknown): value is string {
  return typeof value === "string" && CODES.has(value);
}
/** Safe data only, never permission to schedule or retry. */
export function normalizeConfirmationWarningCodes(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32 || !value.every(isConfirmationWarningCode)) return null;
  return [...new Set(value as string[])].sort();
}

/** Read-only display evidence. Matching it grants no confirmation authority. */
export function readConfirmationWarningCodes(value: unknown, operation: { state: string; attemptToken: string | null; requestHash: string; version: number }): string[] | null {
  if (operation.state !== "CONFIRMATION_REQUIRED" || !operation.attemptToken || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const evidence = value as Record<string, unknown>;
  if (Object.keys(evidence).length !== 4 || Object.keys(evidence).some(key => !["codes", "attemptToken", "requestHash", "version"].includes(key)) ||
      evidence.attemptToken !== operation.attemptToken || evidence.requestHash !== operation.requestHash ||
      !Number.isSafeInteger(evidence.version) || evidence.version !== operation.version || operation.version < 1) return null;
  return normalizeConfirmationWarningCodes(evidence.codes);
}
