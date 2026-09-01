/**
 * The TikTok dual rail.
 *
 * WHY THIS EXISTS (production incident, 2026-09-01)
 * ─────────────────────────────────────────────────
 * TikTok publishing started failing with `reached_active_user_cap`. Post for
 * Me confirmed the cap is on THEIR TikTok app and is shared across all of
 * their customers, and that "TikTok's policies require we hit the limit before
 * we're able to request an increase" — so it cannot be pre-empted from our
 * side. Their recommendation was the TikTok Business API, which "does not
 * implement the same limitations".
 *
 * PFM exposes that as a SECOND, SEPARATE platform enum. Verified against their
 * live OpenAPI spec (https://api.postforme.dev/docs, fetched 2026-09-01):
 * `CreateSocialAccountDto.platform` enumerates
 *   ["facebook","instagram","x","tiktok","youtube","pinterest","linkedin",
 *    "bluesky","threads","tiktok_business"]
 * and `platform_data` / `platform_configurations` each carry a distinct
 * `tiktok` key and `tiktok_business` key. One PFM social account is created
 * under exactly ONE of those values, at auth-url time.
 *
 * ⛔ SO THE SLUG IS NOT GLOBALLY FLIPPABLE. Every already-connected account
 * holds a `providerAccountId` (`sa_*`) that PFM issued under `tiktok`. Sending
 * `tiktok_business` for those rows addresses a connection they do not have, so
 * a global flip would break EVERY creator's TikTok posting at once — turning a
 * partial outage into a total one, during the outage.
 *
 * THE RAIL
 * ────────
 *   - Accounts already connected as `tiktok` keep publishing as `tiktok`.
 *   - NEW connections are started as `tiktok_business` (buildAuthRedirectUrl).
 *   - `ConnectedAccount.providerPlatformSlug` records which one a row holds,
 *     stamped straight from PFM's own `SocialAccount.platform` on reconcile.
 *   - NULL means "written before the column existed" and MUST keep meaning
 *     what it meant then — hence the `tiktok` fallback below and NO backfill.
 *   - Creators are asked to reconnect; once they do, they are on Business.
 *
 * ⚠️ The Prisma `Platform` enum deliberately stays INSTAGRAM | TIKTOK |
 * YOUTUBE | FACEBOOK. This is ONE platform with two connection methods; the
 * method belongs on the account, not on the platform. A `TIKTOK_BUSINESS`
 * enum value would ripple through rails, planner, metrics, and every switch in
 * the codebase for no benefit.
 *
 * ⚠️ Metrics need nothing here. `normalizeMetrics` in post-for-me.ts already
 * reads BOTH shapes off the same OR-chain (`view_count ?? video_views`,
 * `like_count ?? likes`, …), so a Business account's
 * TikTokBusinessPostMetricsDto lands on the same columns as the consumer one.
 */

import type { Platform } from "@prisma/client";

/** PFM's platform enum value for the TikTok Business connection. */
export const PFM_TIKTOK_BUSINESS = "tiktok_business";
/** PFM's platform enum value for the original (consumer) TikTok connection. */
export const PFM_TIKTOK = "tiktok";

/** The account fields the rail decisions read. Structural so a Prisma row, an
 * API response object, and a test fixture all satisfy it without casting. */
export interface TikTokRailAccount {
  platform: Platform | string;
  provider: string;
  providerPlatformSlug?: string | null;
}

/**
 * The outbound PFM platform slug for one account.
 *
 * `storedSlug` is `ConnectedAccount.providerPlatformSlug`. It is only ever
 * consulted for TikTok, and only to recognise the ONE alternate value — an
 * unknown or null slug falls back to the platform-derived one, so a garbage
 * value can never be sent upstream.
 */
export function pfmPlatformSlug(
  platform: Platform | string,
  storedSlug?: string | null,
): "instagram" | "tiktok" | "tiktok_business" | "youtube" | "facebook" {
  const p = String(platform).toUpperCase();
  if (p === "INSTAGRAM") return "instagram";
  if (p === "YOUTUBE") return "youtube";
  if (p === "FACEBOOK") return "facebook";
  if (p === "TIKTOK") {
    return storedSlug === PFM_TIKTOK_BUSINESS ? PFM_TIKTOK_BUSINESS : PFM_TIKTOK;
  }
  throw new Error(`POST_FOR_ME does not support platform ${platform}`);
}

/**
 * The slug a BRAND NEW connect should be started under. Every new TikTok
 * connection goes onto the Business rail; nothing else changes.
 */
export function pfmConnectPlatformSlug(
  platform: Platform | string,
): ReturnType<typeof pfmPlatformSlug> {
  return pfmPlatformSlug(
    platform,
    String(platform).toUpperCase() === "TIKTOK" ? PFM_TIKTOK_BUSINESS : null,
  );
}

/**
 * Is this account on the LEGACY TikTok rail — i.e. does it still need moving
 * onto TikTok Business?
 *
 * ⚠️ NO ENV GATE. An earlier draft put the three creator prompts behind a
 * `TIKTOK_RECONNECT_PROMPT` flag so they could ship dark. The owner ruled
 * against it (2026-09-01: "Just implement anyway ... Switch builds a dual and
 * then just makes people reconnect. Just mention it in the UI"), having
 * accepted the two open vendor risks himself: whether a personal TikTok
 * account can connect on the Business rail (he is testing that), and Post for
 * Me's word that Business is not subject to the same cap ("I trust them").
 * Do not reintroduce a flag here without the owner asking for one.
 *
 * Deliberately narrow, because a blanket warning on accounts that are fine is
 * the failure mode to avoid:
 *   - TikTok only. Instagram/YouTube/Facebook are untouched.
 *   - Post for Me only. A TIKTOK_DIRECT row publishes through OUR own TikTok
 *     app, has nothing to do with PFM's shared app cap, and must never be told
 *     to reconnect.
 *   - Already on `tiktok_business` → false. That is the finished state.
 */
export function needsTikTokBusinessReconnect(
  account: TikTokRailAccount,
): boolean {
  return (
    String(account.platform).toUpperCase() === "TIKTOK" &&
    account.provider === "POST_FOR_ME" &&
    account.providerPlatformSlug !== PFM_TIKTOK_BUSINESS
  );
}
