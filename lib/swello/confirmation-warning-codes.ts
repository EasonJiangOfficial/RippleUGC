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

/** The true sentence when a send asked the creator to confirm (409
 * needs_confirmation), or null when none did. Swello wrote nothing for that
 * account, and while it waits no sibling of its group may be sent
 * (authorized-claim refuses every claim), so only a confirm in Ripple moves
 * it. "Nothing posts" is said only when no account was even attempted. */
export function confirmationRequiredWarning(results: ReadonlyArray<{ status: string; reason?: string }>): string | null {
  if (!results.some(result => result.status === "CONFIRMATION_REQUIRED")) return null;
  const nothingSent = results.every(result => result.status === "CONFIRMATION_REQUIRED" || (result.status === "SKIPPED" && result.reason === "NOT_AUTHORIZED"));
  return `The posting partner asked you to confirm this post first. Open the post in Ripple to review it and confirm, or pick a new time. ${nothingSent ? "Nothing posts until you confirm." : "The accounts waiting on your confirmation do not post until you confirm."}`;
}

/** K14: the creator confirmed a facebook_not_linked warning on this attempt
 * (SwelloConfirmationAttempt.warningEvidence). */
export function confirmedFacebookNotLinked(warningEvidence: unknown): boolean {
  const codes = warningEvidence && typeof warningEvidence === "object" ? (warningEvidence as { codes?: unknown }).codes : undefined;
  return normalizeConfirmationWarningCodes(codes)?.includes("facebook_not_linked") === true;
}

/** K14 evidence that the posting partner skipped the Facebook cross-post: the
 * receipt's own word (`facebook_crosspost: false`), or, when it says nothing,
 * a confirmed facebook_not_linked warning. An explicit `true` never is. */
export function facebookCrosspostSkipped(word: unknown, warned: boolean): boolean {
  return word === false || (typeof word !== "boolean" && warned);
}
