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
import { isHardCredentialFailureMessage } from "@/lib/posts/session-invalidated";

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
