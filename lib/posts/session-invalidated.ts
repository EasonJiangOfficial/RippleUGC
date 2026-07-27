/**
 * Classify account-level publish failures — both in post activity logs (the
 * post-detail banner) and in raw provider error text (the needsReauthAt
 * stamping logic in lib/posts/needs-reauth.ts). Kept single-source here so
 * every caller agrees on what counts as a HARD provider-credential failure
 * worth surfacing.
 *
 * TWO DISJOINT FAMILIES, and the split is the point:
 *  - CREDENTIAL failures (Meta session invalidated / permission revoked /
 *    Page permissions never granted, TikTok dead refresh token) — re-running
 *    OAuth fixes them, so they imply "reconnect" and stamp needsReauthAt.
 *  - Meta's IDENTITY CHECKPOINT — reconnecting cannot fix it; a human must
 *    confirm their identity inside Meta. Never implies reconnect, never
 *    stamps needsReauthAt. See META_IDENTITY_CONFIRMATION below.
 */
export interface PostLogLike {
  level: string;
  message: string;
}

// Meta/Facebook shapes (recon 2026-07-11: ~12x across 5 pages). "permission
// revoked" is recon-paraphrased from real PFM error text, not a verified
// literal production string — see the needs-reauth module's CONCERNS note for
// the sim-vs-live drift risk if PFM's actual wording differs.
//
// "confirm your identity" was ALSO listed here until 2026-07-26 and that was
// wrong — see META_IDENTITY_CONFIRMATION below. It is not a credential
// failure at all, and classifying it as one sent creators into a reconnect
// loop that could never clear the block.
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
    NEVER_GRANTED_PAGE_PERMISSION.source,
  ].join("|"),
  "i",
);

// Meta identity checkpoint — a TERMINAL owner action, NOT a credential
// failure and NOT a reconnect. Verified production shape:
//   "Failed to post to Facebook Confirm your identity before you can publish
//    as this Page"
// The OAuth token is valid and the scopes are granted; Meta has put an
// identity checkpoint on the PERSON who administers the Page (ID / business
// verification, surfaced in Meta Account Quality) and refuses publishing
// until that human completes it in Meta's own UI.
//
// This is deliberately kept OUT of SESSION_INVALIDATED and out of
// isHardCredentialFailureMessage, because treating it as a credential
// failure is actively harmful, not merely imprecise:
//   1. postNeedsAccountReconnect -> the post-detail banner told the creator
//      to "Reconnect your social to publish" and blamed an "expired or
//      invalidated" login session. Disconnecting and re-authorizing mints a
//      fresh, identically-blocked token, so the next publish fails the same
//      way — a reconnect loop with no exit.
//   2. isHardCredentialFailureMessage -> stampNeedsReauthIfHardFailure
//      (lib/posts/needs-reauth.ts) set ConnectedAccount.needsReauthAt, which
//      flips tokenExpired for the account UI and enrols it in the
//      reconnect-nag cron (lib/posts/token-expiry-scan.ts) — nagging the
//      creator to perform the one action that cannot help.
// Terminality needs no extra wiring: the publish paths only auto-retry on a
// transient axios status (lib/providers/pfm-backoff.ts#isRetryablePfmError),
// and Meta returns a non-429 4xx here, so the target stays FAILED for a
// human decision. What this class needs is the RIGHT instruction, which
// AccountReconnectBanner now renders as its own notice.
const META_IDENTITY_CONFIRMATION = /confirm your identity/i;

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

// ─── YouTube resumable-upload (videos.insert) 403s — DELIBERATELY excluded ──
//
// Per Google's own error table (developers.google.com/youtube/v3/docs/errors,
// videos.insert section, verified 2026-07-26) there are exactly THREE
// `forbidden (403)` reasons for this method:
//   - `forbidden`               — no description given.
//   - `forbiddenLicenseSetting` — "The request attempts to set an invalid
//                                 license for the video."
//   - `forbiddenPrivacySetting` — "The request attempts to set an invalid
//                                 privacy setting for the video."
// None of the three are a hard credential failure, so none are folded into
// isHardCredentialFailureMessage below:
//   - forbiddenLicenseSetting / forbiddenPrivacySetting are OUR OWN request
//     rejecting a metadata value (license / privacyStatus) the channel isn't
//     eligible for — a request-shape/channel-eligibility problem, not a
//     broken token. Reconnecting changes nothing: the very next retry with
//     the same metadata fails identically.
//   - bare `forbidden` carries no Google-documented reason text, so it is
//     genuinely ambiguous from the message alone. We do NOT guess it into a
//     reconnect prompt: a dead/revoked Google OAuth token surfaces as 401
//     (unauthenticated — the credential itself is rejected), not 403
//     (authenticated but not authorized) — the mere fact this is a 403 is
//     evidence AGAINST a credential cause. A false "reconnect" nudge on a
//     healthy channel sends the creator through a pointless OAuth flow,
//     which is worse than the generic failure message they'd see instead.
// This stays unclassified/non-reauth BY DESIGN — see
// lib/posts/__tests__/needs-reauth.test.ts's negative coverage for all three
// shapes (locks the decision so a future edit doesn't silently fold one in).

/**
 * True for Meta's identity-checkpoint shape — a TERMINAL action the Page's
 * human owner must complete in Meta's own UI. Explicitly NOT a credential
 * failure: never implies reconnect, never stamps needsReauthAt. See the
 * META_IDENTITY_CONFIRMATION comment above for why conflating the two put
 * creators in an unbreakable reconnect loop.
 */
export function isMetaIdentityConfirmationMessage(message: string): boolean {
  return META_IDENTITY_CONFIRMATION.test(message);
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
 *
 * Meta's identity checkpoint (isMetaIdentityConfirmationMessage) is
 * deliberately EXCLUDED: the credential is fine, so stamping needsReauthAt
 * would nag the creator to reconnect an account that reconnecting cannot fix.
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

/**
 * True when an ERROR log is Meta's identity checkpoint. Drives its own
 * post-detail notice — one that does NOT say "reconnect", because the fix is
 * an identity confirmation the Page's owner completes inside Meta.
 */
export function postNeedsMetaIdentityConfirmation(
  logs: readonly PostLogLike[],
): boolean {
  return logs.some(
    (l) => l.level === "ERROR" && isMetaIdentityConfirmationMessage(l.message),
  );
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
