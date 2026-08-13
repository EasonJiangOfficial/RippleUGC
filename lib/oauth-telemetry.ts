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
 * (popup_blocked_fallback, opener_null_selfnav, connect_timeout) can't reach
 * this from the browser, so they `sendOAuthBeacon(…)` into the thin 204 sink at
 * app/api/telemetry/oauth/route.ts, which calls this.
 *
 * A failure count is meaningless without a total, so `logOAuthStart` emits the
 * matching `evt=oauth_start` denominator from every OAuth-start route.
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
  | "webview_blocked"
  /** The 90s spinner cap fired: we never heard a completion signal. NOT proof
   * the connect failed (a COOP-severed opener looks identical) — it is proof
   * the OPENER learned nothing, which is the population we can actually size. */
  | "connect_timeout"
  /** A connect START marker was still live when the SAME user started the SAME
   * platform again — the previous start's callback never arrived. Observed at
   * retry time, so it under-counts users who abandon and never come back;
   * `evt=oauth_start` is the denominator that makes it interpretable. */
  | "start_no_callback";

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
  "connect_timeout",
  "start_no_callback",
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
 * The DENOMINATOR. Every failure branch above counts a numerator; without a
 * count of how many connects were STARTED, `grep evt=oauth_failure` can only
 * say "N people hit branch X", never "X is Y% of all connects" — and the
 * biggest population of all (started, then nothing at all happened) has no
 * failure line by definition. One `evt=oauth_start` line per start route hit
 * makes "starts minus terminal outcomes" a subtraction instead of a guess.
 */
export interface OAuthStartLog {
  platform: string;
  transport: OAuthTransport;
  /** Which connect provider the start route resolved to (POST_FOR_ME / *_DIRECT). */
  provider?: string | null;
  /** True for a campaign-scoped connect, false for the /accounts-level one. */
  campaignScoped?: boolean;
  userId?: string | null;
}

/** Emit exactly one single-line `evt=oauth_start` record. Same shape rules as
 * {@link logOAuthFailure}: allow-listed bounded fields only, one grep-able
 * line, `console.log` (a start is not a warning). */
export function logOAuthStart(x: OAuthStartLog): void {
  const record = {
    evt: "oauth_start" as const,
    platform: x.platform,
    transport: x.transport,
    ...(x.provider !== undefined ? { provider: x.provider } : {}),
    ...(x.campaignScoped !== undefined
      ? { campaignScoped: x.campaignScoped }
      : {}),
    ...(x.userId !== undefined ? { userId: x.userId } : {}),
    ts: Date.now(),
  };
  console.log("[oauth]", JSON.stringify(record));
}

/** Where browser-side branches POST their beacon (see the sink's docblock). */
export const OAUTH_TELEMETRY_ENDPOINT = "/api/telemetry/oauth";

/** Body shape the sink at {@link OAUTH_TELEMETRY_ENDPOINT} accepts. */
export interface OAuthBeaconPayload {
  branch: OAuthFailureBranch;
  platform: string | null;
  transport?: OAuthTransport;
  reason?: string;
}

/**
 * Fire a client-side telemetry beacon, from contexts where the page may be
 * about to unload (`sendBeacon` is the only transport the browser promises to
 * finish in that window — a `fetch` is cancelled with the document).
 *
 * NEVER throws and never blocks: SSR has no `navigator`, jsdom has no
 * `sendBeacon`, and a user with beacons disabled must still be able to connect.
 * `send` is injectable so callers can assert the payload in unit tests without
 * stubbing browser globals. Returns whether the beacon was handed off.
 */
export function sendOAuthBeacon(
  payload: OAuthBeaconPayload,
  send?: (url: string, body: string) => void,
): boolean {
  try {
    const body = JSON.stringify(payload);
    if (send) {
      send(OAUTH_TELEMETRY_ENDPOINT, body);
      return true;
    }
    if (
      typeof navigator === "undefined" ||
      typeof navigator.sendBeacon !== "function"
    ) {
      return false;
    }
    return navigator.sendBeacon(OAUTH_TELEMETRY_ENDPOINT, body);
  } catch {
    // Telemetry must never break a connect.
    return false;
  }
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
