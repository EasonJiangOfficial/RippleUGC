/**
 * Classify account-level publish failures — both in post activity logs (the
 * post-detail banner) and in raw provider error text (the needsReauthAt
 * stamping logic in lib/posts/needs-reauth.ts). Kept single-source here so
 * every caller agrees on what counts as a HARD provider-credential failure
 * worth surfacing.
 *
 * THREE DISJOINT FAMILIES, and the split is the point:
 *  - CREDENTIAL failures (Meta session invalidated / permission revoked,
 *    TikTok dead refresh token) — re-running OAuth fixes them, so they imply
 *    "reconnect" and stamp needsReauthAt.
 *  - Meta's IDENTITY CHECKPOINT — reconnecting cannot fix it; a human must
 *    confirm their identity inside Meta. Never implies reconnect, never
 *    stamps needsReauthAt. See META_IDENTITY_CONFIRMATION below.
 *  - Meta's "Page permissions never granted" shape — TRANSIENT, not a hard
 *    credential failure at all (production proves 58% of retries succeed
 *    with zero reconnect involved). Advisory only: it still drives its own
 *    reconnect-banner copy via isNeverGrantedPagePermissionMessage /
 *    postHasNeverGrantedPagePermissionFailure, but never stamps needsReauthAt.
 *    See NEVER_GRANTED_PAGE_PERMISSION below.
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
//
// PULLED OUT OF THE HARD-FAILURE COMPOSITE (2026-07-29): this shape was folded
// into SESSION_INVALIDATED below until this date, which fed
// isHardCredentialFailureMessage and stamped ConnectedAccount.needsReauthAt —
// and needsReauthAt is a ONE-WAY LATCH (retry-publish.ts's terminal precheck
// refuses every retry against a flagged account without calling the provider
// at all; the only exits are a successful publish or an OAuth reconnect
// reconciling the same PFM account id). That classification is factually
// wrong about terminality: production proves this error self-heals with NO
// re-authorization — e.g. ScheduledPost cms2b7xmo000joj0o3mefk2dq failed at
// 2026-07-27T02:02:22 and the SAME account/page published successfully at
// 02:07:04 (FB post 2957916811215289), two more identical cases exist, and
// globally 42 of 73 Facebook retries succeeded (58%; 14 of 16 on 07-27/07-28).
// So the flag was a reconnect loop with no exit for a creator whose ONLY
// problem was bad luck on a transient Meta/PFM hiccup — exactly the failure
// mode META_IDENTITY_CONFIRMATION was already pulled out for in f3251184 /
// PR #1108 ("a reconnect loop with no exit"). Mirrors that precedent: kept as
// its own advisory-only matcher, never folded back into the hard-failure set.
// Do NOT re-add this to SESSION_INVALIDATED / isHardCredentialFailureMessage —
// see lib/posts/__tests__/needs-reauth.test.ts and
// lib/posts/__tests__/session-invalidated.test.ts for the regression coverage
// that locks this decision in.
const NEVER_GRANTED_PAGE_PERMISSION =
  /permission\(s\) must be granted|before impersonating a user['’]s page/i;

const SESSION_INVALIDATED = new RegExp(
  [
    "session has been invalidated",
    "error validating access token",
    "permission (?:was |has been )?revoked",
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

/** True for the never-granted-Page-permission Meta shape specifically — the
 * account's token is valid but the creator never granted the Page
 * permissions PFM needs to post. NOT a subset of isSessionInvalidatedMessage:
 * this shape was pulled OUT of SESSION_INVALIDATED on 2026-07-29 (see the
 * NEVER_GRANTED_PAGE_PERMISSION comment above) precisely because it is its
 * own disjoint, transient class, not a hard credential failure. */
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
 *
 * Meta's never-granted-Page-permission shape (isNeverGrantedPagePermissionMessage)
 * is ALSO deliberately excluded as of 2026-07-29 (it is no longer part of
 * SESSION_INVALIDATED above): it is transient, not a dead credential — see the
 * NEVER_GRANTED_PAGE_PERMISSION comment for the production evidence and the
 * one-way-latch harm this caused.
 */
export function isHardCredentialFailureMessage(message: string): boolean {
  return (
    isSessionInvalidatedMessage(message) ||
    isTikTokRefreshTokenDeadMessage(message)
  );
}

/**
 * True when a reconnect-worthy ERROR log is present — drives the post-detail
 * banner's "Reconnect" notice. Deliberately checks isNeverGrantedPagePermissionMessage
 * in ADDITION to isSessionInvalidatedMessage (rather than relying on the
 * latter alone): that shape was pulled out of SESSION_INVALIDATED on
 * 2026-07-29 so it stops being treated as a HARD credential failure (see
 * NEVER_GRANTED_PAGE_PERMISSION's comment), but the advisory banner still
 * needs to show — retry-first, reconnect-second — copy for it, so the
 * trigger condition here is unchanged from before that fix.
 */
export function postNeedsAccountReconnect(logs: readonly PostLogLike[]): boolean {
  return logs.some(
    (l) =>
      l.level === "ERROR" &&
      (isSessionInvalidatedMessage(l.message) ||
        isNeverGrantedPagePermissionMessage(l.message)),
  );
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

// ─── Terminal post states where the reconnect notice is stale, not current ──
//
// postNeedsAccountReconnect (above) is a pure log classifier: it looks for
// ANY historical ERROR log ever written to the post, with no success/current-
// status exit. That is correct for "should this class of failure ever show a
// reconnect notice" but wrong for "should the notice render RIGHT NOW" — a
// stale ERROR log outlives the failure it described. Production scenario:
// Facebook's stale/transient Page-permission error latches an ERROR log, a
// retry succeeds, the target reaches PUBLISHED and the post reaches
// PostStatus.PUBLISHED (lib/posts/status-transitions.ts: PARTIALLY_PUBLISHED
// -> PUBLISHED fires exactly on "retry-target succeeded for last failing
// target") — yet the stale ERROR log is still in `post.logs`, so
// postNeedsAccountReconnect still returns true and the banner still tells a
// fully-published creator to reconnect.
//
// PostLogLike / PostLog carry no target/account id (see retry-publish.ts's
// account-vs-post-scoping note — that is a DIFFERENT, deeper defect), so this
// module cannot ask "has THIS target's failure specifically been superseded."
// What it CAN do without new plumbing is ask "is there anything left to
// reconnect FOR" using PostStatus, which the client already has:
//   - PUBLISHED — every target already succeeded. Nothing to reconnect.
//   - CANCELLED / REJECTED — the post itself is dead; "reconnect to publish"
//     is a null instruction (there is nothing left to publish).
// Every other status (FAILED, PARTIALLY_PUBLISHED, PUBLISHING, SCHEDULED,
// PENDING_APPROVAL) may still have a target waiting on account action, so the
// notice keeps rendering there — unchanged from before this fix.
const RECONNECT_MOOT_POST_STATUSES = new Set([
  "PUBLISHED",
  "CANCELLED",
  "REJECTED",
]);

/**
 * True when `postStatus` means an account-reconnect notice would be stale
 * current-state, not a live one — see the comment above. Callers (the
 * post-detail page) should skip rendering the reconnect banner entirely when
 * this is true, regardless of what postNeedsAccountReconnect says about the
 * log history.
 */
export function isReconnectNoticeMootForPostStatus(postStatus: string): boolean {
  return RECONNECT_MOOT_POST_STATUSES.has(postStatus);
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
