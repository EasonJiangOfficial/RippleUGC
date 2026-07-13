/**
 * creator capability — the ONE canonical, DB-authoritative predicate for "may
 * this account use a CREATOR-native surface?" (dual-account F2).
 *
 * WHY THIS EXISTS
 *   Before PR #818 the only creators were `role === "CREATOR"` accounts, so
 *   creator-native routes gated with a bare `role === "CREATOR"` check. #818
 *   added `isCreatorEnabled` so a `role === "BRAND"` owner (brand OR community
 *   leader) can film/post/join campaigns under the SAME login. Those routes now
 *   403 the very users whose #818 nav links there.
 *
 * THE RULE
 *   Creator-capable iff:
 *     - role === "CREATOR"  (the classic creator, unchanged), OR
 *     - role === "BRAND" && isCreatorEnabled === true  (dual-account opt-in).
 *
 *   Consumed by reading BOTH fields fresh from the DB at each call site (never
 *   from a cached JWT claim), per the audit's DB-authoritative directive.
 *
 * WHAT IT DELIBERATELY DOES NOT GRANT
 *   - `AccountRole.VA` (a dedicated ULTRA VA account — global role "VA"): NOT
 *     creator-capable. A VA gains NOTHING from this predicate.
 *   - A `role === "BRAND"` owner WITHOUT `isCreatorEnabled`: still blocked
 *     (byte-identical to today's `role !== "CREATOR"` 403).
 *   - A team-member VA/editor has global `role === "CREATOR"` already, so they
 *     pass via the CREATOR branch exactly as they did before — no NEW grant.
 *
 * Pure, dependency-free so it is trivially unit-testable and safe to import
 * anywhere.
 */

/** The minimal user shape the capability predicate reads. */
export interface CreatorCapabilityUser {
  role?: string | null;
  isCreatorEnabled?: boolean | null;
}

/**
 * True when `user` may use a CREATOR-native surface: a classic `CREATOR`, or a
 * `BRAND` account (brand or community) that opted into a creator account via
 * `isCreatorEnabled`. Everything else (VA, non-enabled BRAND, null) is false.
 */
export function isCreatorCapable(
  user: CreatorCapabilityUser | null | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "CREATOR") return true;
  return user.role === "BRAND" && user.isCreatorEnabled === true;
}
