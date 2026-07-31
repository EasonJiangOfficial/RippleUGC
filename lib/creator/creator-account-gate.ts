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
 *      operator-provisioned row that is actually delivering MAX-or-better (a
 *      non-Stripe sentinel with a non-FREE effective plan, or ULTRA/ADMIN) is
 *      left exactly as-is so a grant is never downgraded or clobbered. A row
 *      the anti-trial-recycle rail has acted against (recycleTainted — see
 *      lib/connected-account/recycle-taint.ts) is DENIED the placement: the
 *      enable itself still succeeds (flag only), but permanent MAX — strictly
 *      stronger than the 7-day trial the rail exists to deny — is never handed
 *      to a recycled throwaway.
 *
 * Pure + dependency-light (only the `sub_` classifier + the pure effectivePlan
 * from lib/plan; the async taint lookup stays in the caller) so the same
 * decisions can be exercised in isolation and reused by any future caller.
 */
import {
  effectivePlan,
  isRealStripeSubscriptionId,
  type EffectivePlanUser,
} from "@/lib/plan";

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
 * User-facing note for an enable whose MAX placement was DENIED by the
 * anti-trial-recycle rail. The enable itself succeeded (the creator surface is
 * on); the copy stays neutral — it must not read as an accusation or leak the
 * rail's mechanics — and points at support, the same escape hatch the admin
 * false-positive heal (trial-restore.ts) serves.
 */
export const CREATOR_RECYCLE_DENIED_MESSAGE =
  "Creator account enabled. This account isn't eligible for the included Max plan — contact support if you think that's a mistake.";

/**
 * The plan outcome for an ALLOWED enable, decided from the caller's own row.
 *   - "place-max":          write plan=MAX + the dual-account sentinel +
 *                           trialDecisionMade so effectivePlan is durably MAX.
 *   - "billing-untouched":  a REAL Stripe payer — enable the facet, never touch
 *                           plan/billing.
 *   - "already-provisioned": already delivering MAX-or-better via a deliberate
 *                           grant (a non-Stripe sentinel like admin-override / a
 *                           prior dual-account placement whose effective plan is
 *                           NOT FREE) or an operator tier (ULTRA/ADMIN) — enable
 *                           the facet, never downgrade.
 *   - "recycle-denied":     a placement CANDIDATE the anti-trial-recycle rail
 *                           has acted against — enable the facet ONLY, never
 *                           the MAX grant, and report maxGranted=false with
 *                           {@link CREATOR_RECYCLE_DENIED_MESSAGE}.
 */
export type CreatorPlacementDecision =
  | { readonly kind: "place-max" }
  | { readonly kind: "billing-untouched" }
  | { readonly kind: "already-provisioned" }
  | { readonly kind: "recycle-denied" };

/** Everything the placement decision needs — the effective-plan input row. */
export type CreatorPlacementSnapshot = EffectivePlanUser;

/** Caller-supplied facts the pure decision cannot look up itself. */
export interface CreatorPlacementContext {
  /**
   * True when the anti-trial-recycle rail has acted (or would act) against this
   * row — computed by hasRecycleTaintedSocials (lib/connected-account/
   * recycle-taint.ts). Denies the place-max outcome only: real payers and
   * already-provisioned rows are classified exactly as before.
   */
  readonly recycleTainted: boolean;
}

/**
 * Decide the plan outcome for an ALLOWED enable. Pure; no DB (the async
 * recycle-taint lookup is injected via `context`).
 *
 * NEVER overwrites a deliberate billing/grant anchor:
 *   - a REAL `sub_` subscription   → billing untouched (a PRO/MAX payer),
 *   - a non-Stripe sentinel whose effective plan is NOT FREE (admin-override
 *     comp, or a prior dual-account placement) → already provisioned, leave the
 *     plan as-is,
 *   - no sub + ULTRA/ADMIN         → operator tier at/above MAX, never downgrade.
 *
 * Everything else is a placement CANDIDATE — a row whose effective access is
 * self-serve (FREE, or MAX/PRO riding solely on a lapsing trial), INCLUDING the
 * dead-end {effective-FREE + non-real sentinel} residue a recycle demotion used
 * to leave behind (plan FREE written, sentinel not cleared): such a row is NOT
 * "at MAX-or-better", so classifying it already-provisioned would falsely
 * report maxGranted and strand the user on FREE with no self-serve path back.
 * A candidate is placed on permanent MAX unless the recycle rail has acted
 * against the row (`context.recycleTainted`) — then the enable proceeds
 * flag-only ("recycle-denied") so a recycled throwaway can never re-obtain via
 * enable-creator something stronger than the trial the rail revoked.
 */
export function decideCreatorPlacement(
  snapshot: CreatorPlacementSnapshot,
  context: CreatorPlacementContext,
): CreatorPlacementDecision {
  if (snapshot.stripeSubscriptionId != null) {
    if (isRealStripeSubscriptionId(snapshot.stripeSubscriptionId)) {
      return { kind: "billing-untouched" };
    }
    // Non-Stripe sentinel. Only treat it as a deliberate live grant when it is
    // actually DELIVERING a non-FREE effective plan (operator comps stay
    // untouched). {effective FREE + sentinel} is recycle-demotion residue —
    // fall through to the candidate path.
    if (effectivePlan(snapshot) !== "FREE") {
      return { kind: "already-provisioned" };
    }
  } else if (snapshot.plan === "ADMIN") {
    // No subscription anchor. The operator tier is durable and must never be
    // downgraded by a MAX write. (ULTRA sat beside ADMIN here until spec Q17
    // deleted it; such a row is now stored as MAX, which the subscription-anchor
    // branch above already handles.)
    return { kind: "already-provisioned" };
  }
  // Placement candidate. The anti-trial-recycle rail outranks the placement:
  // a row it acted against gets the facet, never the permanent-MAX grant.
  if (context.recycleTainted) {
    return { kind: "recycle-denied" };
  }
  return { kind: "place-max" };
}
