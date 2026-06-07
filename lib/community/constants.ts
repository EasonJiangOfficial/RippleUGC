/**
 * Client-safe Community constants.
 *
 * Pure values with NO server imports (no Prisma, no next/server, no ioredis via
 * auth/session). Client components (e.g. the Sidebar) import the COMMUNITY org
 * discriminator from HERE — never from the `@/lib/community` barrel, which
 * re-exports server-only modules and would drag Prisma/ioredis into the browser
 * bundle and break `next build`.
 */

/** Org sub-type discriminator value for a metrics-only community org. */
export const COMMUNITY_ORG_TYPE = "COMMUNITY" as const;

/** Brand nav prefixes hidden for COMMUNITY orgs (pay-cycles + payments). */
export const COMMUNITY_HIDDEN_BRAND_NAV: ReadonlySet<string> = new Set([
  "/brand/payments",
]);
