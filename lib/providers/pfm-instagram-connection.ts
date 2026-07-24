/**
 * Resolves which Post for Me Instagram connection method we pin at
 * auth-url time — `connection_type` on PFM's `InstagramProviderData`
 * (verified against the PFM OpenAPI spec, api.postforme.dev/docs,
 * 2026-07-24). It is the ONE required field in the ONE platform_data
 * object PFM exposes with a required field; every other platform
 * (tiktok/youtube/facebook) only has an optional `permission_overrides`.
 *
 * Left unset, PFM does not pin a connection method for us, and users are
 * bounced between Meta's two Instagram OAuth flows:
 *   - "instagram" (Login with Instagram): the user authenticates with
 *     their Instagram username/password directly. No Facebook Page
 *     required. This is PFM's own documented default.
 *   - "facebook": the user authenticates with Facebook and picks a
 *     linked Instagram account. Requires a connected Facebook Page.
 *
 * Standalone module by design — ZERO heavy imports (no axios, no Prisma,
 * no lib/providers/post-for-me). lib/oauth-pfm-return.ts (the OAuth-start
 * interstitial) is imported by edge/middleware-adjacent routes, and
 * lib/providers/registry.ts deliberately keeps provider modules lazily
 * imported to keep those route bundles small. Both post-for-me.ts and
 * oauth-pfm-return.ts import this module — pulling in post-for-me.ts's
 * axios+Prisma dependency graph here would defeat that.
 */

export type PfmInstagramConnectionType = "instagram" | "facebook";

/**
 * Reads `POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE`, trimmed + lowercased.
 * Any value other than exactly "instagram" or "facebook" (unset, blank,
 * or garbage) falls back to "instagram" — the vendor default and the
 * simplest path for creators (no linked Facebook Page needed). Never
 * throws: this is read on the OAuth hot path.
 */
export function resolvePfmInstagramConnectionType(): PfmInstagramConnectionType {
  const normalized = process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE?.trim().toLowerCase();
  if (normalized === "instagram" || normalized === "facebook") {
    return normalized;
  }
  return "instagram";
}
