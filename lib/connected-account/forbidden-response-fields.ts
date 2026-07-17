/**
 * The ConnectedAccount columns that must NEVER be serialized into a
 * browser-facing response.
 *
 * TWO classes live here, unified into ONE canonical list:
 *  - SECRETS: the AES-256-GCM ciphertexts (accessToken, refreshToken,
 *    pageAccessToken, browserCookies), the residential proxyUrl, and the
 *    anti-detection fingerprintSeed — a leaked token is a cross-tenant
 *    account-takeover primitive on an impersonation-readable ("View as") route.
 *  - RAW LIFECYCLE METADATA: cookieLinkedAt / cookieExpiresAt — never expose the
 *    raw timestamps; if a caller needs cookie health, return DERIVED status
 *    fields (cookieLinked / cookieExpired / cookieExpiresInDays) instead.
 *
 * This is the single source of truth the connected-account response sentinels
 * assert against — both the post-detail credential sentinel
 * (app/api/posts/[id]/__tests__) and the campaign PATCH sentinel
 * (app/api/campaigns/[id]/__tests__). Keeping ONE list is what stops a route's
 * projection from drifting past a sentinel that omits a key (codex F4: the PATCH
 * sentinel formerly omitted the two cookie timestamps, masking a live leak).
 */
export const CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS = [
  // ── secrets ──
  "accessToken",
  "refreshToken",
  "pageAccessToken",
  "browserCookies",
  "proxyUrl",
  "fingerprintSeed",
  // ── raw cookie lifecycle metadata (derive status booleans instead) ──
  "cookieLinkedAt",
  "cookieExpiresAt",
] as const;

export type ConnectedAccountForbiddenResponseField =
  (typeof CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS)[number];
