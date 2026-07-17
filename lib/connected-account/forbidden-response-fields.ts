/**
 * The ConnectedAccount columns that must NEVER reach a browser-facing response,
 * split into TWO contracts (codex F5-r4). A SINGLE combined list conflated two
 * different rules and — because it happened to omit `needsReauthAt` — let a
 * response-body sentinel iterate it while never actually proving needsReauthAt was
 * stripped (codex FINAL F5: "documented but not in the exported array").
 *
 *  1. CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS — the SECRETS: the AES-256-GCM
 *     ciphertexts (accessToken, refreshToken, pageAccessToken, browserCookies),
 *     the residential proxyUrl, and the anti-detection fingerprintSeed. There is
 *     NO legitimate reason to even SELECT these into an impersonation-readable
 *     ("View as") route — a leaked token is a cross-tenant account-takeover
 *     primitive. SELECT-SHAPE sentinels assert this list never appears in a
 *     connectedAccount `select`.
 *
 *  2. CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS — a SUPERSET: the secrets PLUS
 *     the RAW lifecycle metadata (cookieLinkedAt / cookieExpiresAt / needsReauthAt).
 *     Unlike the secrets, the raw timestamps MAY be SELECTED where a route DERIVES
 *     status from them (the accounts + campaign-GET routes select all three to
 *     derive cookieLinked / cookieExpired / cookieExpiresInDays / tokenExpired),
 *     but the RAW values must be STRIPPED before responding — return the DERIVED
 *     booleans instead. RESPONSE-BODY sentinels assert this (superset) list never
 *     appears in the serialized body, against non-null seeded values so absence is
 *     actually proven.
 *
 * These two are the single source of truth the connected-account response
 * sentinels assert against — the post-detail credential sentinel
 * (app/api/posts/[id]/__tests__) and the campaign GET/PATCH sentinels
 * (app/api/campaigns/[id]/__tests__). Keeping ONE pair of lists is what stops a
 * route's projection from drifting past a sentinel that omits a key.
 */

/**
 * SECRET columns — never even SELECTED into an impersonation-readable route (no
 * verb has a legitimate reason to query them). Select-shape sentinels iterate this.
 */
export const CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS = [
  "accessToken",
  "refreshToken",
  "pageAccessToken",
  "browserCookies",
  "proxyUrl",
  "fingerprintSeed",
] as const;

export type ConnectedAccountForbiddenSelectField =
  (typeof CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS)[number];

/**
 * SUPERSET — the secrets PLUS the raw cookie/re-auth lifecycle timestamps. The
 * timestamps are selectable ONLY where a verb derives status booleans from them;
 * NONE of these may be serialized into the response body. Response-body sentinels
 * iterate this list.
 */
export const CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS = [
  ...CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
  // ── raw lifecycle metadata (derive status booleans instead) ──
  "cookieLinkedAt",
  "cookieExpiresAt",
  // needsReauthAt drives tokenExpired for PFM accounts (accounts + campaign-GET
  // routes select then STRIP it); centralized here (was documented-only, codex F5).
  "needsReauthAt",
] as const;

export type ConnectedAccountForbiddenResponseField =
  (typeof CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS)[number];
