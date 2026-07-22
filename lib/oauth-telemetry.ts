/**
 * OAuth failure telemetry — one structured, greppable line per failure branch.
 *
 * The reported "instead of a popup it goes to the site, then login does
 * nothing" was un-triageable from production logs because the failure branches
 * were INVISIBLE: a bare JSON 401 with no marker, a CSP-blocked inline script
 * with no report-uri, a full-page redirect to the wrong host. Each branch now
 * emits a single `evt=oauth_failure` JSON line so every failure population can
 * be sized with a `grep evt=oauth_failure` in Vercel logs instead of guessing
 * from HTTP status codes.
 *
 * Server branches call `logOAuthFailure` directly. Client-only branches
 * (popup_blocked_fallback, opener_null_selfnav) can't reach this from the
 * browser, so they `navigator.sendBeacon("/api/telemetry/oauth", …)` into the
 * thin 204 sink at app/api/telemetry/oauth/route.ts, which calls this.
 */
import type { OAuthTransport } from "@/lib/oauth-transport";

export type OAuthFailureBranch =
  | "session_absent"
  | "provider_mismatch"
  | "wrong_platform"
  | "invalid_state"
  | "provider_denied"
  | "token_exchange_failed"
  | "no_channel"
  | "account_in_use"
  | "bound_elsewhere"
  | "reconcile_empty"
  | "popup_blocked_fallback"
  | "opener_null_selfnav"
  | "webview_blocked";

/** The closed set of branch names — used by the beacon sink to reject
 * arbitrary client-supplied strings before they reach the log. */
export const OAUTH_FAILURE_BRANCHES: ReadonlySet<string> = new Set<OAuthFailureBranch>([
  "session_absent",
  "provider_mismatch",
  "wrong_platform",
  "invalid_state",
  "provider_denied",
  "token_exchange_failed",
  "no_channel",
  "account_in_use",
  "bound_elsewhere",
  "reconcile_empty",
  "popup_blocked_fallback",
  "opener_null_selfnav",
  "webview_blocked",
]);

export interface OAuthFailureLog {
  branch: OAuthFailureBranch;
  platform: string | null;
  transport?: OAuthTransport;
  userId?: string | null;
  reason?: string | null;
  detail?: string | null;
}

/**
 * Emit exactly one single-line JSON log record for an OAuth failure branch.
 * Always `console.warn` (not error) — these are expected, diagnosable outcomes,
 * not crashes. The record is a single line (no embedded newlines) so it stays
 * one grep-able Vercel log entry.
 */
export function logOAuthFailure(x: OAuthFailureLog): void {
  // Only allow-listed, bounded fields ever reach the log — never raw upstream
  // provider prose (which is echoed nowhere).
  const record = {
    evt: "oauth_failure" as const,
    branch: x.branch,
    platform: x.platform,
    ...(x.transport !== undefined ? { transport: x.transport } : {}),
    ...(x.userId !== undefined ? { userId: x.userId } : {}),
    ...(x.reason !== undefined ? { reason: x.reason } : {}),
    ...(x.detail !== undefined ? { detail: x.detail } : {}),
    ts: Date.now(),
  };
  console.warn("[oauth]", JSON.stringify(record));
}

/**
 * Map a callback's terminal `reason`/error slug to its telemetry branch, so the
 * existing fail helpers (tiktokFail / youtubeFail / redirectFail / PFM failUrl)
 * emit a consistent `evt=oauth_failure` line without each site hand-picking a
 * branch. Unknown slugs fall back to `token_exchange_failed` (the generic
 * "connect couldn't complete" bucket).
 */
export function branchForReason(reason: string): OAuthFailureBranch {
  const r = reason.toLowerCase();
  if (r === "session_expired") return "session_absent";
  if (r === "provider_mismatch") return "provider_mismatch";
  if (r === "account_in_use") return "account_in_use";
  if (r === "wrong_platform") return "wrong_platform";
  if (r.includes("no_channel")) return "no_channel";
  if (r.includes("invalid_state") || r.includes("invalid_campaign"))
    return "invalid_state";
  if (r.includes("denied")) return "provider_denied";
  return "token_exchange_failed";
}
