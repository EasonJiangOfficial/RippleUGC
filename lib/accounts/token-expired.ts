/**
 * "Is this stored credential dead?" — the ONE definition.
 *
 * This expression used to be copy-pasted, character for character, into
 * app/api/accounts/route.ts and app/api/campaigns/[id]/route.ts. A third
 * surface (the campaigns LIST route, which feeds the composer) needed it, so
 * it moved here instead of being spelled a third time.
 *
 * Placeholder-token providers (POST_FOR_ME and OUTSTAND — see
 * lib/providers/placeholder-token.ts): the aggregator holds and refreshes the
 * real platform credential, so our `tokenExpiresAt` is null and meaningless
 * for those rows. `needsReauthAt` is the honest signal instead — stamped by
 * the publish path on a HARD credential failure (lib/posts/needs-reauth.ts)
 * and by the Outstand `account.token_expired` webhook
 * (lib/providers/outstand-reconcile.ts).
 * Direct providers: a real `tokenExpiresAt` expiry, with a 24h grace window
 * for TikTok (one refresh cycle) so a transient gap doesn't alarm.
 *
 * ⚠️ This branch is keyed off {@link holdsPlaceholderToken}, NOT off a
 * `=== "POST_FOR_ME"` literal. The literal was correct only while Post for Me
 * was the sole aggregator: an OUTSTAND row fell through to the
 * `tokenExpiresAt` branch, which is always null for it, so a DEAD Outstand
 * connection reported healthy — green badge, still selectable, failing only at
 * publish time. The predicate is symmetric and stays correct whichever
 * aggregator `NON_ADMIN_PROVIDER` currently points at.
 *
 * NOTE this is the WHOLE of "can this account publish?". There used to be a
 * second reason, `accountNeedsProviderReconnect` ("stored against an
 * aggregator other than the one NON_ADMIN_PROVIDER names"), and surfaces had
 * to consult both. It was wrong: publishing routes per-row on
 * ConnectedAccount.provider, never on the env var, so ten live OUTSTAND rows
 * publish perfectly well while the default points at Post for Me. Deleted
 * 2026-08-20; do not reintroduce a provider-mismatch predicate here.
 *
 * RETIRED PROVIDERS (2026-08-20). Outstand is no longer a publishing provider
 * and its code is being removed. Ten live OUTSTAND rows across four creators
 * still exist, so those creators are told to reconnect BEFORE the removal
 * lands, rather than discovering it as a publish failure afterwards. A
 * retired provider is dead by definition, so it does not wait for an OBSERVED
 * failure (`needsReauthAt`) the way a live aggregator does.
 *
 * This is UI-only. The publish path never consults this predicate: the
 * worker's per-target loop gates on `disconnectedAt` and `tokenExpiresAt`
 * (worker/index.ts), and `retryPublishTarget`'s terminal precheck reads the
 * `needsReauthAt` COLUMN (lib/posts/retry-publish.ts:156), which this does not
 * write. Already-scheduled posts against these accounts keep publishing
 * exactly as before; only new composer selection is blocked.
 */
import { addHours, isBefore } from "date-fns";
import { holdsPlaceholderToken } from "@/lib/providers/placeholder-token";

/**
 * Providers we have STOPPED publishing through. Every stored row against one
 * is dead regardless of what its timestamps say. Remove a name from here only
 * when the provider comes back, never to quieten the banner.
 */
const RETIRED_PROVIDERS: readonly string[] = ["OUTSTAND"];

/** True when we have stopped publishing through this provider. */
export function isRetiredProvider(provider: string): boolean {
  return RETIRED_PROVIDERS.includes(provider);
}

export function isAccountTokenExpired(account: {
  provider: string;
  platform: string;
  tokenExpiresAt: Date | null;
  needsReauthAt: Date | null;
}): boolean {
  if (isRetiredProvider(account.provider)) return true;
  if (holdsPlaceholderToken(account.provider))
    return account.needsReauthAt != null;
  if (!account.tokenExpiresAt) return false;
  return account.platform.toUpperCase() === "TIKTOK"
    ? isBefore(addHours(account.tokenExpiresAt, 24), new Date())
    : isBefore(account.tokenExpiresAt, new Date());
}
