/**
 * ONE absent/blank test for every OAuth client credential this repo puts on
 * the wire, plus the shared vocabulary for classifying a provider's auth-class
 * refusal.
 *
 * ## Why this module exists
 *
 * A worker service deployed WITHOUT `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
 * used to send the LITERAL STRING `"undefined"` as the client_id — the classic
 * `process.env.GOOGLE_CLIENT_ID!` non-null assertion, which TypeScript happily
 * accepts and which `URLSearchParams` then stringifies. Google answers
 * `invalid_client — The OAuth client was not found.`, which reads like a
 * deleted OAuth client in Google Cloud Console but is purely an unset env var
 * on one service. Drive got a request-time preflight for this (#1087/#1090);
 * `lib/token-refresh.ts` did NOT, and kept the exact same non-null-asserted
 * pattern for YouTube (Google) and TikTok.
 *
 * The fix for "one call site got hardened and its twin did not" is a SHARED
 * predicate, not a second copy of the same three lines. Every credential
 * preflight in the repo routes through `missingOAuthEnvVars` so the next
 * platform inherits the guard instead of re-deriving it.
 *
 * Pure and dependency-free ON PURPOSE: importable from `lib/drive/**`,
 * `lib/token-refresh.ts`, and the worker's boot path alike without dragging in
 * prisma / ioredis / axios.
 */

/**
 * Names (preserving the caller's order) of env vars that are missing, empty,
 * or whitespace-only right now — `[]` when all of them are configured.
 *
 * Whitespace-only counts as MISSING: a var pasted with a stray newline is not
 * a usable credential, and `" "` on the wire fails exactly as opaquely as
 * `"undefined"` does.
 */
export function missingOAuthEnvVars(names: readonly string[]): string[] {
  return names.filter((name) => !process.env[name]?.trim());
}

/**
 * Synthetic provider-error code used when OUR preflight refuses to make the
 * request, so an alert can distinguish "we never called out" from "the
 * provider rejected us". Never returned by Google or TikTok.
 */
export const MISSING_CLIENT_CREDENTIALS = "missing_client_credentials";

/**
 * OAuth 2.0 `error` codes that mean "the CLIENT is wrong" (our deployment's
 * problem) rather than "this grant is dead" (the user's problem).
 *
 * `invalid_client` is the one this repo has actually been burned by. Both
 * Google and TikTok emit the RFC 6749 §5.2 set, so one table serves both.
 */
export const OAUTH_CONFIG_FAULT_ERRORS: ReadonlySet<string> = new Set([
  "invalid_client",
  "unauthorized_client",
]);

/**
 * The OAuth 2.0 `error` code meaning THIS user's grant is dead (revoked,
 * expired, password changed). Only that user can fix it, by reconnecting.
 */
export const OAUTH_GRANT_FAULT_ERROR = "invalid_grant";

/**
 * Pull the provider's OAuth `error` code out of a failure, whatever shape it
 * arrived in:
 *   - an axios rejection  → `err.response.data.error`
 *   - a 200-with-error-body (TikTok does this) → `body.error`
 *
 * Duck-typed rather than using `axios.isAxiosError` so it keeps working under
 * the repo's `vi.mock("axios", …)` test doubles, which replace the default
 * export with a bare `{ post, get }` object that has no helper methods.
 */
export function readOAuthErrorCode(candidate: unknown): string | undefined {
  if (!candidate || typeof candidate !== "object") return undefined;
  const withResponse = candidate as { response?: { data?: unknown } };
  const body =
    withResponse.response && typeof withResponse.response === "object"
      ? withResponse.response.data
      : candidate;
  if (!body || typeof body !== "object") return undefined;
  const { error } = body as { error?: unknown };
  return typeof error === "string" && error.length > 0 ? error : undefined;
}

/** Same, for the human-readable half of an OAuth error body. */
export function readOAuthErrorDescription(candidate: unknown): string {
  if (!candidate || typeof candidate !== "object") return "";
  const withResponse = candidate as { response?: { data?: unknown } };
  const body =
    withResponse.response && typeof withResponse.response === "object"
      ? withResponse.response.data
      : candidate;
  if (!body || typeof body !== "object") return "";
  const { error_description: description } = body as {
    error_description?: unknown;
  };
  return typeof description === "string" ? description : "";
}
