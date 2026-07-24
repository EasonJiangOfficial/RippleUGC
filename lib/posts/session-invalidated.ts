/**
 * Detect Meta/session-invalidated and TikTok dead-refresh-token publish
 * failures — both in post activity logs (the post-detail reconnect banner)
 * and in raw provider error text (the needsReauthAt stamping logic in
 * lib/posts/needs-reauth.ts). Kept single-source here so every caller agrees
 * on what counts as a HARD provider-credential failure worth surfacing.
 */
export interface PostLogLike {
  level: string;
  message: string;
}

// Meta/Facebook shapes (recon 2026-07-11: ~12x across 5 pages). "permission
// revoked" / "confirm your identity" are recon-paraphrased from real PFM
// error text, not verified literal production strings — see the needs-reauth
// module's CONCERNS note for the sim-vs-live drift risk if PFM's actual
// wording differs.
//
// permission\(s\) must be granted / before impersonating a user's page
// (added 2026-07-21): a DIFFERENT Meta failure class than the two above —
// the token itself is valid, but the creator unchecked page permissions in
// Facebook's consent dialog, so PFM never received a scope it needs to
// impersonate the page and every publish fails identically forever. This IS
// a verified literal production string (copy-pasted from the failing
// publish's PostLog, not recon-paraphrased) — 3 accounts, 33 straight
// failures over 9 days on one of them, all invisible before this fix because
// nothing in the old allowlist matched it:
//   "Any of the pages_read_engagement, pages_manage_metadata,
//   pages_read_user_content, pages_manage_ads, pages_show_list or
//   pages_messaging permission(s) must be granted before impersonating a
//   user's page. (Request failed with status code 400)"
// The permission list is dynamic (varies by which scope Meta cites), so we
// match on the stable suffix rather than the full sentence. `user['’]s`
// tolerates both straight and curly apostrophes since we don't control which
// one Meta's API emits.
//
// Kept as its own named pattern (rather than inlined into SESSION_INVALIDATED
// below) so callers that need to tell "session expired" apart from "Page
// permissions never granted" — e.g. the post-detail reconnect banner, which
// names the actual fix (approve ALL requested permissions) for this class —
// can match on it directly instead of re-deriving/duplicating the regex.
const NEVER_GRANTED_PAGE_PERMISSION =
  /permission\(s\) must be granted|before impersonating a user['’]s page/i;

const SESSION_INVALIDATED = new RegExp(
  [
    "session has been invalidated",
    "error validating access token",
    "permission (?:was |has been )?revoked",
    "confirm your identity",
    NEVER_GRANTED_PAGE_PERMISSION.source,
  ].join("|"),
  "i",
);

// TikTok's dead-refresh-token shape (recon 2026-07-11: 7x in 48h for
// @spc_T328PgqXW49u). Kept as its own regex — different platform, different
// wording — combined into isHardCredentialFailureMessage below rather than
// folded into SESSION_INVALIDATED, so the Meta-specific banner copy
// (postNeedsAccountReconnect / AccountReconnectBanner, which literally says
// "invalidated by Meta") never fires on a TikTok-only failure.
const TIKTOK_REFRESH_TOKEN_DEAD = /refresh token is invalid or expired/i;

export function isSessionInvalidatedMessage(message: string): boolean {
  return SESSION_INVALIDATED.test(message);
}

/** True for the never-granted-Page-permission Meta shape specifically (a
 * subset of isSessionInvalidatedMessage) — the account's token is valid but
 * the creator never granted the Page permissions PFM needs to post. */
export function isNeverGrantedPagePermissionMessage(message: string): boolean {
  return NEVER_GRANTED_PAGE_PERMISSION.test(message);
}

export function isTikTokRefreshTokenDeadMessage(message: string): boolean {
  return TIKTOK_REFRESH_TOKEN_DEAD.test(message);
}

/**
 * True for ANY hard provider-credential failure this module knows how to
 * recognize — a dead refresh token or an invalidated/revoked session —
 * regardless of platform. Shared by the publish paths' failure handling
 * (worker/index.ts, lib/posting/batch-publish.ts — neither auto-retries
 * these) and the needsReauthAt stamping logic (lib/posts/needs-reauth.ts,
 * which flags the account for reconnect). Deliberately NOT used by
 * postNeedsAccountReconnect / the post-detail banner, which stays scoped to
 * the Meta-specific shape its copy names explicitly.
 */
export function isHardCredentialFailureMessage(message: string): boolean {
  return (
    isSessionInvalidatedMessage(message) ||
    isTikTokRefreshTokenDeadMessage(message)
  );
}

export function postNeedsAccountReconnect(logs: readonly PostLogLike[]): boolean {
  return logs.some((l) => l.level === "ERROR" && isSessionInvalidatedMessage(l.message));
}

/** True when a reconnect-worthy ERROR log is specifically the never-granted-
 * Page-permission Meta shape — lets the reconnect banner pick copy that names
 * the actual fix (approve ALL requested permissions) instead of the generic
 * "session expired" wording. */
export function postHasNeverGrantedPagePermissionFailure(
  logs: readonly PostLogLike[],
): boolean {
  return logs.some(
    (l) => l.level === "ERROR" && isNeverGrantedPagePermissionMessage(l.message),
  );
}

/** Platforms mentioned in recovery logs for a session-invalidated failure. */
export function reconnectPlatformsFromLogs(logs: readonly PostLogLike[]): string[] {
  const platforms = new Set<string>();
  for (const log of logs) {
    if (!isSessionInvalidatedMessage(log.message)) continue;
    const match = log.message.match(/Recovered stuck ([A-Z]+)/);
    if (match) platforms.add(match[1].toLowerCase());
  }
  return [...platforms];
}
