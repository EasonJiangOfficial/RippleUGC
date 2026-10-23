/**
 * Which providers store a PLACEHOLDER in `ConnectedAccount.accessToken`.
 *
 * POST_FOR_ME and OUTSTAND are aggregators: they hold and refresh the real
 * platform credential themselves and we never see one. Their OAuth callbacks
 * still have to write SOMETHING into the non-null `accessToken` column, so they
 * write an encrypted marker string:
 *
 *   the Outstand callback (deleted 2026-08-24) → encrypt("outstand:" + providerAccountId)
 *
 * That marker DECRYPTS FINE. Nothing throws. It is only rejected at the far end,
 * by the platform, as `The access token is invalid or not found in the request.`
 * — which is why this class of bug reads as "the user must reconnect" when
 * reconnecting can never fix it (the next connect writes the same placeholder).
 *
 * ⚠️ ANY code that decrypts `ConnectedAccount.accessToken` and puts it on the
 * wire to open.tiktokapis.com / graph.facebook.com / graph.instagram.com /
 * googleapis.com MUST first check {@link holdsPlaceholderToken}. Adding a new
 * aggregator provider means adding it to the table below;
 * `__tests__/placeholder-token-providers.test.ts` fails if a route drifts away
 * from this table, so the guard cannot silently rot the way it did for OUTSTAND.
 */
import type { ProviderName } from "@/lib/providers/types";

/** Providers whose `accessToken` is a marker, never a usable platform token. */
export const PLACEHOLDER_TOKEN_PROVIDERS = [
  "POST_FOR_ME",
  "OUTSTAND",
] as const satisfies readonly ProviderName[];

export type PlaceholderTokenProvider =
  (typeof PLACEHOLDER_TOKEN_PROVIDERS)[number];

/**
 * True when this account's stored `accessToken` is a placeholder, so a direct
 * platform API call with it is guaranteed to fail auth. Takes the raw column
 * value (a plain String, not a Prisma enum) so every caller can pass
 * `account.provider` unchanged.
 */
export function holdsPlaceholderToken(
  provider: string | null,
): provider is PlaceholderTokenProvider {
  return (PLACEHOLDER_TOKEN_PROVIDERS as readonly string[]).includes(
    provider ?? "",
  );
}

/**
 * TikTok privacy levels each aggregator can ACTUALLY honour.
 *
 * `app/api/accounts/[id]/tiktok-creator-info/route.ts` cannot ask TikTok what
 * this creator allows (that is the whole point — we have no token), so it
 * answers from this table. The values state what the AGGREGATOR will apply, not
 * what TikTok natively supports, because offering a level the provider silently
 * drops would publish PUBLICLY a video the creator marked SELF_ONLY:
 *
 *   - POST_FOR_ME maps our four-value enum onto its own `privacy_status`
 *     "public" | "private" (lib/providers/post-for-me.ts#mapTikTokPrivacy), so
 *     both ends of that mapping are real.
 *   - OUTSTAND's create-post body carried caption + media only — the
 *     provider is retired and its client is deleted; no privacy field, so
 *     PUBLIC_TO_EVERYONE is the only outcome we can truthfully promise.
 *
 * Typed as a total Record over the union ON PURPOSE: adding a provider to
 * {@link PLACEHOLDER_TOKEN_PROVIDERS} without declaring its privacy capability
 * here is a COMPILE error, not a silent wrong promise.
 */
export const AGGREGATOR_TIKTOK_PRIVACY_OPTIONS: Readonly<
  Record<PlaceholderTokenProvider, readonly string[]>
> = {
  POST_FOR_ME: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
  OUTSTAND: ["PUBLIC_TO_EVERYONE"],
};

/**
 * ⛳ THE THIRD CASE: A PARTNER HANDLE HAS NO TOKEN AT ALL, AND A HUMAN POSTS IT.
 *
 * `provider: "PARTNER"` (lib/connected-account/rails.ts#PARTNER_PROVIDER) is an
 * admin-set BOOSTED handle. It is deliberately absent from `ProviderName` and
 * absent from {@link PLACEHOLDER_TOKEN_PROVIDERS}, because it is not an API
 * provider and its `accessToken` is `""` — not a marker, nothing at all. So it
 * fell past the aggregator branch of
 * `app/api/accounts/[id]/tiktok-creator-info/route.ts` into the `!accessToken`
 * branch and every creator with a boosted TikTok handle saw
 * "Account is not authenticated, please reconnect" — advice that is impossible
 * to follow, since the creator does not own that account and can never OAuth it.
 *
 * Why the FULL set, where an aggregator gets a restricted one: a partner opens
 * the TikTok app and posts by hand, so every level TikTok itself offers can be
 * honoured. {@link AGGREGATOR_TIKTOK_PRIVACY_OPTIONS} is short because an
 * aggregator's API silently DROPS levels it cannot map; nothing is mapped
 * through an API here, so nothing can be silently dropped.
 */
export const PARTNER_TIKTOK_PRIVACY_OPTIONS: readonly string[] = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
];
