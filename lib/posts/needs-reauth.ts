/**
 * ConnectedAccount.needsReauthAt stamping/clearing — the health-sweep #40 fix
 * (real PFM publish failures were invisible to users because
 * app/api/accounts/route.ts hardcoded tokenExpired:false for every
 * POST_FOR_ME account, on the false assumption that PFM's transparent
 * refresh covers every failure mode. It covers routine token refresh but NOT
 * a dead refresh token / revoked permission / invalidated session — those
 * land only in PostLog today).
 *
 * WHO CALLS THIS
 * ──────────────
 *  - stampNeedsReauthIfHardFailure: called from every place a publish
 *    failure is recorded per target — worker/index.ts's per-target publish
 *    loop and lib/posting/batch-publish.ts's per-target batch-result demux
 *    (applyBatchResult). Best-effort by design: callers `.catch()` this so a
 *    DB hiccup here never changes the publish outcome, exactly like the
 *    existing scheduleTransientRetryIfEligible / scheduleCapRetryIfEligible
 *    calls at those same sites.
 *  - clearNeedsReauth: called wherever a publish to the account NEXT
 *    SUCCEEDS (proves the credential is alive again), and from
 *    lib/providers/pfm-reconcile.ts's upsert `update` branch (a completed
 *    re-auth reconciling into the same row proves the credential was
 *    replaced).
 *
 * IDEMPOTENCY / FIRST-DETECTION-WINS
 * ───────────────────────────────────
 * stampNeedsReauthIfHardFailure's WHERE clause requires needsReauthAt IS
 * NULL, so a second (third, Nth) hard failure for an account already
 * flagged is a zero-row UPDATE — the ORIGINAL detection timestamp is never
 * bumped forward by a later, unrelated failure of the same account.
 */
import { prisma } from "@/lib/prisma";
import {
  isHardCredentialFailureMessage,
  isNeverGrantedPagePermissionMessage,
  isTikTokRefreshTokenDeadMessage,
  isSessionInvalidatedMessage,
} from "@/lib/posts/session-invalidated";
import { formatHandle } from "@/lib/platform-display";
import { holdsPlaceholderToken } from "@/lib/providers/placeholder-token";

/**
 * Stamp `needsReauthAt = now()` on `connectedAccountId` when `failureText`
 * matches a known HARD provider-credential failure shape (dead refresh
 * token, invalidated/revoked session — see
 * lib/posts/session-invalidated.ts#isHardCredentialFailureMessage) AND the
 * account isn't already flagged.
 *
 * Returns true when this call actually stamped the row (useful for tests /
 * logging); false for every non-qualifying message AND for a qualifying
 * message on an account that was already flagged (no-op, first detection
 * wins).
 *
 * Deliberately does NOT stamp for transient errors (429/5xx/timeouts), media
 * processing errors, or any other error shape not in the allowlist — those
 * are not evidence the credential itself is dead.
 */
export async function stampNeedsReauthIfHardFailure(
  connectedAccountId: string,
  failureText: string,
): Promise<boolean> {
  if (!isHardCredentialFailureMessage(failureText)) return false;
  const result = await prisma.connectedAccount.updateMany({
    where: { id: connectedAccountId, needsReauthAt: null },
    data: { needsReauthAt: new Date() },
  });
  return result.count > 0;
}

/**
 * Clear a previously-stamped needsReauthAt. No-op (0 rows) when the account
 * was already healthy — safe to call unconditionally on every successful
 * publish regardless of provider.
 */
export async function clearNeedsReauth(
  connectedAccountId: string,
): Promise<void> {
  await prisma.connectedAccount.updateMany({
    where: { id: connectedAccountId, needsReauthAt: { not: null } },
    data: { needsReauthAt: null },
  });
}

const REAUTH_PLATFORM_LABELS: Record<string, string> = {
  FACEBOOK: "Facebook",
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
};

/**
 * Build the actionable "reconnect" message for `retryPublishTarget`'s
 * terminal precheck (an account already flagged `needsReauthAt`, whose next
 * retry can only fail the exact same way). Names the SPECIFIC failure class
 * via the existing per-class matchers in session-invalidated.ts — a "Reconnect
 * Facebook — Ripple needs page permissions" style message — instead of a
 * generic "reconnect" nudge, when a recent hard-failure message is available
 * to classify. Falls back to a generic-but-still-actionable message when none
 * is (e.g. the flag was set from an older post whose PostLog isn't in scope).
 *
 * `recentFailureText` should be the most recent hard-credential-shaped ERROR
 * PostLog message observed for this target/account, if any — callers decide
 * how far back to look.
 */
/**
 * The label an expired-token account row should show — shared by
 * components/accounts/AccountsContent.tsx and app/campaigns/[id]/page.tsx so the two surfaces
 * never disagree about the same account. PR #1113 taught the accounts page
 * to distinguish these two classes but only reached that ONE page (the
 * campaign detail page's connected-account cards were out of its owned
 * paths and kept showing a generic, occasionally-misleading "Expired" for
 * both classes until this fix).
 *
 * Placeholder-token providers (POST_FOR_ME, OUTSTAND — see
 * lib/providers/placeholder-token.ts): the aggregator auto-refreshes the
 * underlying OAuth token transparently, so a flagged row (tokenExpired driven
 * by needsReauthAt) is NEVER an actual token expiry — it's a dead refresh
 * token, revoked permission, or invalidated session. "Token Expired" would be
 * misleading (and gives the creator no explanation of what to do); name the
 * actual state instead. Keyed off the shared predicate rather than a
 * `=== "POST_FOR_ME"` literal, which gave OUTSTAND rows the wrong copy.
 * Direct-provider accounts (META_DIRECT/TIKTOK_DIRECT/YOUTUBE_DIRECT): the
 * flag reflects a real `tokenExpiresAt`-based expiry (see
 * app/api/accounts/route.ts / app/api/campaigns/[id]/route.ts), so the
 * literal label is accurate.
 */
export function reconnectBadgeLabel(provider: string): string {
  return holdsPlaceholderToken(provider) ? "Needs Reconnect" : "Token Expired";
}

export function reauthActionMessage(
  platform: string,
  username: string,
  recentFailureText?: string | null,
): string {
  const label = REAUTH_PLATFORM_LABELS[platform.toUpperCase()] ?? platform;
  if (recentFailureText) {
    if (isNeverGrantedPagePermissionMessage(recentFailureText)) {
      return `Reconnect ${label} — Ripple needs a Page permission ${formatHandle(username)} didn't grant last time. Reconnect and approve every requested permission.`;
    }
    if (isTikTokRefreshTokenDeadMessage(recentFailureText)) {
      return `Reconnect TikTok — ${formatHandle(username)}'s access expired and can't auto-refresh. Reconnect the account to keep posting.`;
    }
    if (isSessionInvalidatedMessage(recentFailureText)) {
      return `Reconnect ${label} — ${formatHandle(username)}'s session was invalidated. Reconnect the account to keep posting.`;
    }
  }
  return `Reconnect ${label} — ${formatHandle(username)} needs to be reconnected before Ripple can publish to it again.`;
}
