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
 *
 * INVARIANT (pinned by override-source.test.ts): the lock requires BOTH a
 * non-null amount AND source === "BRAND". Every writer that clears an override
 * nulls the amount and the source TOGETHER (brand override route "reset",
 * post-payment buildUpdateData with paymentOverride === null), so the amount can
 * never be nulled while a stale "BRAND" source lingers — a state that would
 * silently evaporate the lock. If a future writer can split them, switch this to
 * treat source === "BRAND" alone as locked.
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

/**
 * Pay-relevant flags of a single PlatformPost that is about to become (or
 * already is) a member of a unified video group. Group pay is `.some()`: ONE
 * member that is marked irrelevant, excluded, or carries an override drives the
 * WHOLE video's payout — so these are exactly the fields that let a sibling
 * erase or shadow the brand's decision.
 */
export interface GroupMemberOverrideFlags {
  manualEarningsOverride: unknown;
  overrideSource: string | null;
  markedIrrelevantAt: Date | null;
  excludeFromEarnings: boolean;
}

/**
 * A member is "clean" for grouping purposes when it carries NONE of the
 * pay-suppressing / pay-overriding levers: not marked irrelevant, not excluded
 * from earnings, and no manual override of its own. Only clean members may be
 * grouped WITH a brand-locked member — anything else would let the grouping
 * operation itself zero or corrupt the brand's payout.
 */
function isCleanGroupMember(m: GroupMemberOverrideFlags): boolean {
  return (
    m.markedIrrelevantAt == null &&
    m.excludeFromEarnings !== true &&
    m.manualEarningsOverride == null
  );
}

/**
 * Money-safety guard for the MANUAL grouping routes (unified-videos create +
 * link). Group-level pay is `.some()`, so a creator who groups a brand-locked
 * video with a "dirty" sibling (marked irrelevant, excluded, or self-overridden)
 * can erase or corrupt the brand's payout WITHOUT ever touching the brand-locked
 * row — the grouping OPERATION is the erase lever (the irrelevant/exclude flag
 * or a rival override propagates across the whole group). When the resulting
 * group would contain any brand-locked member, every OTHER member must be clean.
 *
 * Returns the first offending non-brand-locked member (for logging/telemetry),
 * or null when the group is safe to form. A group with no brand-locked member is
 * always safe here (returns null) — pre-existing sibling rules are unchanged.
 * The legit "clean repost grouping" case (all other members clean) is allowed.
 */
export function findBrandLockGroupConflict(
  members: readonly GroupMemberOverrideFlags[],
): GroupMemberOverrideFlags | null {
  if (!members.some(isBrandLockedOverride)) return null;
  return (
    members.find(
      (m) => !isBrandLockedOverride(m) && !isCleanGroupMember(m),
    ) ?? null
  );
}
