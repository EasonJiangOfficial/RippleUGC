/**
 * Manual-payout override attribution — the ONE place server code names the
 * PlatformPost.overrideSource actor and decides who may edit an override.
 *
 * Column semantics (see prisma/schema.prisma PlatformPost.overrideSource):
 *  - "BRAND"  — the brand set the payout amount (brand override route);
 *  - "SELF"   — the creator set their own amount (finances post-payment route);
 *  - null     — no override, OR a legacy pre-attribution override (unknown
 *               actor — historically these came from the creator's own
 *               self-override route, so they are treated as the creator's).
 *
 * MONEY SAFETY (mirrors lib/marked-irrelevant): a creator must not be able to
 * clear or overwrite an amount their BRAND set — that would silently move money
 * the brand decided. Only a non-null override with source === "BRAND" is locked
 * to the creator; "SELF" and legacy-null overrides stay creator-editable.
 */

export const OVERRIDE_SOURCE_BRAND = "BRAND";
export const OVERRIDE_SOURCE_SELF = "SELF";

/** 403 body shared by every creator-side path that would erase a brand-set
 *  payout (override change, exclude, or mark-irrelevant on a locked group). */
export const BRAND_LOCKED_OVERRIDE_MESSAGE =
  "Your brand set this payout amount — ask them to change it.";

export type OverrideSource =
  | typeof OVERRIDE_SOURCE_BRAND
  | typeof OVERRIDE_SOURCE_SELF;

/**
 * True when a stored override belongs to the BRAND (locked against creator
 * edits). A null/absent source, a "SELF" source, or the absence of any override
 * amount all return false (the creator may freely edit those). Pure — safe in
 * routes and tests alike.
 */
export function isBrandLockedOverride(
  row:
    | { manualEarningsOverride: unknown; overrideSource: string | null }
    | null
    | undefined,
): boolean {
  return (
    row != null &&
    row.manualEarningsOverride != null &&
    row.overrideSource === OVERRIDE_SOURCE_BRAND
  );
}
