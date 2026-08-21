/**
 * "Is this stored credential dead?" — the ONE definition.
 *
 * This expression used to be copy-pasted, character for character, into
 * app/api/accounts/route.ts and app/api/campaigns/[id]/route.ts. A third
 * surface (the campaigns LIST route, which feeds the composer) needed it, so
 * it moved here instead of being spelled a third time.
 *
 * POST_FOR_ME: PFM refreshes the underlying OAuth token transparently, so our
 * `tokenExpiresAt` is null and meaningless for those rows — `needsReauthAt`
 * (stamped by the publish path on a HARD credential failure, see
 * lib/posts/needs-reauth.ts) is the honest signal instead.
 * Direct providers: a real `tokenExpiresAt` expiry, with a 24h grace window
 * for TikTok (one refresh cycle) so a transient gap doesn't alarm.
 *
 * NOTE this is credential health only. The Post for Me -> Outstand cutover is
 * a SEPARATE reason an account cannot publish — see
 * lib/accounts/provider-cutover.ts#accountNeedsProviderReconnect. A surface
 * that asks "can this account publish?" must consult both.
 */
import { addHours, isBefore } from "date-fns";

export function isAccountTokenExpired(account: {
  provider: string;
  platform: string;
  tokenExpiresAt: Date | null;
  needsReauthAt: Date | null;
}): boolean {
  if (account.provider === "POST_FOR_ME") return account.needsReauthAt != null;
  if (!account.tokenExpiresAt) return false;
  return account.platform.toUpperCase() === "TIKTOK"
    ? isBefore(addHours(account.tokenExpiresAt, 24), new Date())
    : isBefore(account.tokenExpiresAt, new Date());
}
