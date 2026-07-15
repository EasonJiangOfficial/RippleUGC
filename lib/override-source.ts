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
  // Brand adjustment note stamped in lockstep with a BRAND override. Optional so
  // callers that don't select it degrade to amount-only decision comparison (the
  // money-critical field is always the amount). See findBrandLockGroupConflict.
  overrideReason?: string | null;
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
 * A canonical, comparable key for an override amount. The column is a
 * Prisma.Decimal in production (each row a distinct instance, so `===` between
 * two equal-valued Decimals is FALSE) and a plain number in unit tests — both
 * normalize to the same decimal string here, so replicas of one propagated
 * amount compare equal instead of falsely reading as distinct decisions.
 */
function overrideAmountKey(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "object" && typeof (v as { toString?: unknown }).toString === "function") {
    return (v as { toString(): string }).toString();
  }
  return String(v);
}

/**
 * True when two BRAND-locked rows carry the SAME brand decision — identical
 * override AMOUNT and identical override REASON. The brand override route copies
 * one (amount, reason) onto every member of a group, so replicas compare equal
 * here (legitimate propagated lock). A divergence in either field means two
 * DISTINCT brand decisions, which must never be silently merged into one group
 * (the group's `.some()` pay would drop one of the two payouts).
 */
function sameBrandDecision(
  a: GroupMemberOverrideFlags,
  b: GroupMemberOverrideFlags,
): boolean {
  return (
    overrideAmountKey(a.manualEarningsOverride) ===
      overrideAmountKey(b.manualEarningsOverride) &&
    (a.overrideReason ?? null) === (b.overrideReason ?? null)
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
 * Returns the first offending member (for logging/telemetry), or null when the
 * group is safe to form. A group with no brand-locked member is always safe here
 * (returns null) — pre-existing sibling rules are unchanged. The legit "clean
 * repost grouping" case (all other members clean) is allowed, as is a group whose
 * brand-locked members are all REPLICAS of one decision (identical amount+reason,
 * the shape the brand route propagates).
 *
 * Two conflict classes are detected:
 *  1. a non-brand-locked DIRTY sibling (marked irrelevant / excluded /
 *     self-overridden) alongside a brand-locked member — the sibling's flag
 *     zeroes or shadows the brand amount across the `.some()` group; and
 *  2. two or more DISTINCT brand decisions in one candidate group — merging them
 *     would silently drop one brand's payout (there is no decision-id column, so
 *     divergent (amount, reason) is the heuristic for "different decisions").
 */
export function findBrandLockGroupConflict(
  members: readonly GroupMemberOverrideFlags[],
): GroupMemberOverrideFlags | null {
  const brandLocked = members.filter(isBrandLockedOverride);
  if (brandLocked.length === 0) return null;

  // (1) non-brand-locked dirty sibling — unchanged from the original guard.
  const dirtySibling = members.find(
    (m) => !isBrandLockedOverride(m) && !isCleanGroupMember(m),
  );
  if (dirtySibling) return dirtySibling;

  // (2) distinct brand decisions — replicas of the first decision are allowed;
  // the first row that DIVERGES (in amount or reason) is the conflict.
  const first = brandLocked[0];
  const distinct = brandLocked.find((m) => !sameBrandDecision(m, first));
  if (distinct) return distinct;

  return null;
}

/**
 * A group row carrying just enough identity to resolve WHICH override represents
 * the whole video group deterministically. `id` is the PlatformPost id (globally
 * unique — the always-available final tiebreak); `postedAt` may be null for
 * legacy rows without a snapshot; `overrideSource` is optional so callers that
 * omit it degrade to "non-BRAND".
 */
export interface OverrideResolutionRow {
  overrideSource?: string | null;
  postedAt: Date | null;
  id: string;
}

/**
 * Total order used by EVERY payout engine (finances, buildVideoEarningsBreakdown,
 * the pay cycle) so a group carrying more than one override — a legacy/pre-guard
 * group — always resolves to the SAME decision no matter the row/query order.
 * `a` is preferred over `b` when: a is BRAND-sourced and b is not; else the later
 * postedAt wins; else the smaller id wins. Pure + deterministic.
 */
export function isPreferredOverrideRow(
  a: OverrideResolutionRow,
  b: OverrideResolutionRow,
): boolean {
  const aBrand = a.overrideSource === OVERRIDE_SOURCE_BRAND;
  const bBrand = b.overrideSource === OVERRIDE_SOURCE_BRAND;
  if (aBrand !== bBrand) return aBrand;
  const aMs = a.postedAt ? a.postedAt.getTime() : Number.NEGATIVE_INFINITY;
  const bMs = b.postedAt ? b.postedAt.getTime() : Number.NEGATIVE_INFINITY;
  if (aMs !== bMs) return aMs > bMs;
  return a.id < b.id;
}

/**
 * Pick the single override-carrying row that represents a group's payout —
 * BRAND-preferred + deterministic (see isPreferredOverrideRow). The caller passes
 * ONLY rows that already carry an override; returns null for an empty list.
 */
export function pickPreferredOverrideRow<T extends OverrideResolutionRow>(
  overrideRows: readonly T[],
): T | null {
  let best: T | null = null;
  for (const r of overrideRows) {
    if (best === null || isPreferredOverrideRow(r, best)) best = r;
  }
  return best;
}
