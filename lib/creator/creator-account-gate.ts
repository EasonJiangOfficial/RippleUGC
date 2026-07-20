/**
 * Dual-account creator-opt-in AUTHORITY (pure) — the role gate + the permanent
 * -MAX placement decision for POST /api/user/enable-creator.
 *
 * OWNER REQUIREMENT (verbatim): "for a dual account starting from a staff
 * account and creating a creator account, they should be placed on a max plan,
 * only managers and owners, the editors and VAs dont allow them to create
 * creator accounts".
 *
 * Two decisions live here so the route stays thin and both are unit-testable
 * without a DB:
 *
 *   1. {@link canCreateCreatorAccount} — WHO may enable a creator account.
 *      ALLOW the org OWNER (User.role === "BRAND", true for BOTH brand and
 *      community orgs) OR any team membership whose role is MANAGER or OWNER.
 *      REJECT everything else — EDITOR, HEAD_EDITOR, VA, and any unknown/unstored
 *      string — FAIL CLOSED. Case-exact compare (roles are stored upper-case).
 *
 *   2. {@link decideCreatorPlacement} — WHAT plan an ALLOWED enable lands on.
 *      A qualifying enable with NO deliberate billing anchor is placed on the
 *      PERMANENT MAX plan; a real Stripe payer keeps their billing untouched; an
 *      operator-provisioned row (a non-Stripe sentinel, or ULTRA/ADMIN) is left
 *      exactly as-is so a grant is never downgraded or clobbered.
 *
 * Pure + dependency-light (only the `sub_` classifier from lib/plan) so the same
 * decisions can be exercised in isolation and reused by any future caller.
 */
import { isRealStripeSubscriptionId, type EffectivePlanUser } from "@/lib/plan";

/** Membership roles that may create a creator account (case-exact). */
export const CREATOR_ENABLE_ROLES: ReadonlySet<string> = new Set([
  "MANAGER",
  "OWNER",
]);

/**
 * User-facing 403 message for a rejected enable. Surfaced verbatim through
 * {@link toggleCreatorAccount} → toasts / the /enable-creator bridge, so it must
 * read as guidance, not an internal error.
 */
export const CREATOR_ROLE_DENIED_MESSAGE =
  "Only workspace managers and owners can add a creator account. Ask a manager or owner to enable it for you.";

/** The membership fields the role gate reads (a `role` string is enough). */
export interface CreatorGateMembership {
  role: string;
}

/**
 * True when a caller may enable a creator account: the org OWNER (role "BRAND",
 * both org types) OR a delegated seat that is a MANAGER or OWNER. EDITOR /
 * HEAD_EDITOR / VA / unknown strings are rejected (fail closed).
 *
 * @param userRole    the caller's `User.role` (e.g. "BRAND" | "CREATOR" | "VA").
 * @param memberships the caller's Brand/Community team memberships (role only).
 */
export function canCreateCreatorAccount(
  userRole: string | null | undefined,
  memberships: readonly CreatorGateMembership[],
): boolean {
  // Org owner — the org's own account. role === "BRAND" is the owner for BOTH
  // brand and community orgs (orgType is the org sub-type, not the gate).
  if (userRole === "BRAND") return true;
  // A delegated seat qualifies ONLY as MANAGER or OWNER. Case-exact per the
  // stored convention; any other/unknown role fails closed.
  return memberships.some((m) => CREATOR_ENABLE_ROLES.has(m.role));
}

/**
 * The plan outcome for an ALLOWED enable, decided from the caller's own row.
 *   - "place-max":          write plan=MAX + the dual-account sentinel +
 *                           trialDecisionMade so effectivePlan is durably MAX.
 *   - "billing-untouched":  a REAL Stripe payer — enable the facet, never touch
 *                           plan/billing.
 *   - "already-provisioned": already anchored to a plan by a deliberate grant (a
 *                           non-Stripe sentinel like admin-override / a prior
 *                           dual-account placement) or an operator tier
 *                           (ULTRA/ADMIN) — enable the facet, never downgrade.
 */
export type CreatorPlacementDecision =
  | { readonly kind: "place-max" }
  | { readonly kind: "billing-untouched" }
  | { readonly kind: "already-provisioned" };

/** Everything the placement decision needs — the effective-plan input row. */
export type CreatorPlacementSnapshot = EffectivePlanUser;

/**
 * Decide the plan outcome for an ALLOWED enable. Pure; no DB, no clock.
 *
 * NEVER overwrites a deliberate billing/grant anchor:
 *   - a REAL `sub_` subscription  → billing untouched (a PRO/MAX payer),
 *   - any OTHER non-null sub id    → a non-Stripe sentinel (admin-override, or a
 *     prior dual-account placement): already provisioned, leave the plan as-is,
 *   - no sub + ULTRA/ADMIN         → operator tier at/above MAX, never downgrade.
 * Only a row with NO subscription anchor and a self-serve plan (FREE, or a
 * MAX/PRO plan riding solely on a lapsing trial) is placed on permanent MAX.
 */
export function decideCreatorPlacement(
  snapshot: CreatorPlacementSnapshot,
): CreatorPlacementDecision {
  if (snapshot.stripeSubscriptionId != null) {
    return isRealStripeSubscriptionId(snapshot.stripeSubscriptionId)
      ? { kind: "billing-untouched" }
      : { kind: "already-provisioned" };
  }
  // No subscription anchor. Operator tiers at/above MAX are durable and must
  // never be downgraded by a MAX write.
  if (snapshot.plan === "ULTRA" || snapshot.plan === "ADMIN") {
    return { kind: "already-provisioned" };
  }
  // FREE, or a MAX/PRO plan anchored ONLY by a (lapsing) trial with no sub →
  // place on the PERMANENT MAX plan.
  return { kind: "place-max" };
}
