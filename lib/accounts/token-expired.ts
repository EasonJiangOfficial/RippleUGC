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
 * (the Outstand `account.token_expired` webhook used to stamp it too, until
 * the provider was retired and its code deleted on 2026-08-24).
 * Direct providers: a real `tokenExpiresAt` expiry, with a 24h grace window
 * for TikTok (one refresh cycle) so a transient gap doesn't alarm. YouTube
 * (Google) access tokens live ONE HOUR and are refreshed on demand before every
 * publish and sync (lib/providers/youtube-direct.ts) plus by the daily 02:00
 * cron, so the stored expiry is in the past almost all day on a perfectly
 * healthy row. Only a refresh that has kept failing — 48h, two cron cycles —
 * means the grant is dead. Without this, every channel converted to
 * YOUTUBE_DIRECT would read "Needs Reconnect" an hour after connecting and
 * drop out of composer selection.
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
 * ConnectedAccount.provider, never on the env var, so an OUTSTAND row
 * published perfectly well while the default pointed at Post for Me. Deleted
 * 2026-08-20; do not reintroduce an env-var-mismatch predicate here.
 *
 * ⚠️ That is NOT the same thing as the SUPPORT-MATRIX check below
 * ({@link providerSupportsPlatform}). "Stored against a provider other than
 * the default" is fine. "Stored against a provider that cannot serve this
 * platform at all" is not: it throws PROVIDER_PLATFORM_MISMATCH on every
 * publish and every sync, forever, and no reconnect happens because nothing
 * ever told the creator. Production carried a META_DIRECT/FACEBOOK row and a
 * META_DIRECT/TIKTOK row in exactly that state (META_DIRECT serves INSTAGRAM
 * only), both painting as healthy cards.
 *
 * RETIRED PROVIDERS (2026-08-20). The list itself lives in
 * lib/providers/types.ts (`isRetiredProvider`) because the duplicate-account
 * repair in lib/accounts/retire-superseded.ts needs the same answer.
 * Outstand is no longer a publishing provider
 * and its code is being removed. As of 2026-08-25 ONE live OUTSTAND row
 * remains (plus 3 already disconnected) — the "ten live rows across four
 * creators" this comment used to claim was a stale count from 2026-08-20.
 * That creator is told to reconnect BEFORE the removal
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
import type { Platform } from "@prisma/client";
import { holdsPlaceholderToken } from "@/lib/providers/placeholder-token";
import { providerSupportsPlatform } from "@/lib/providers/platform-support";
import { isProviderName, isRetiredProvider } from "@/lib/providers/types";

export function isAccountTokenExpired(account: {
  provider: string;
  platform: string;
  tokenExpiresAt: Date | null;
  needsReauthAt: Date | null;
}): boolean {
  if (isRetiredProvider(account.provider)) return true;
  // ─── AN ACCOUNT WITH NO API RAIL HAS NO TOKEN TO EXPIRE ──────────────────
  //
  // A PARTNER row is a boosted/partner-managed HANDLE: a partner posts to it on
  // the creator's behalf, and Ripple holds no credential for it at all. It is
  // deliberately absent from `ProviderName`, so it is not "a provider whose
  // matrix entry is missing" — it is not an API provider in the first place.
  //
  // Without this branch the support-matrix check below reads that absence as
  // "forbidden pair" and calls the row expired, which paints a false
  // "Reconnect your Instagram account" banner across every page for a creator
  // whose only fault is owning a boosted account. `ReconnectAccountsBanner`
  // filters purely on `tokenExpired`, so there is no downstream exemption to
  // save it. Found 2026-08-26 while seeding local onboarding accounts.
  //
  // ⚠️ This must stay ABOVE the matrix check and BELOW the retired check: a
  // retired provider DID have a rail and genuinely needs a reconnect, so its
  // `true` still wins.
  if (!isProviderName(account.provider)) return false;
  // Forbidden by the support matrix => PROVIDER_PLATFORM_MISMATCH on every
  // publish and every sync, forever. The stored credential may be perfectly
  // fresh, which is exactly why `tokenExpiresAt` cannot catch this and the
  // card painted healthy while the account could never work. Only a reconnect
  // fixes it, so say so on the card instead of failing silently.
  if (
    !providerSupportsPlatform(
      account.provider,
      // Upper-cased for the same reason the TikTok branch below does it: the
      // callers type this as `string`, not the Prisma enum.
      account.platform.toUpperCase() as Platform,
    )
  )
    return true;
  if (holdsPlaceholderToken(account.provider))
    return account.needsReauthAt != null;
  if (!account.tokenExpiresAt) return false;
  const platform = account.platform.toUpperCase();
  if (platform === "TIKTOK") {
    return isBefore(addHours(account.tokenExpiresAt, 24), new Date());
  }
  if (platform === "YOUTUBE") {
    return isBefore(addHours(account.tokenExpiresAt, 48), new Date());
  }
  return isBefore(account.tokenExpiresAt, new Date());
}
