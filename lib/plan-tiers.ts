/**
 * lib/plan-tiers.ts — THE ONE PLACE THE `Plan` UNION IS WRITTEN DOWN.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Before it, FOUR modules each declared their own hand-written copy of the
 * Prisma `Plan` enum:
 *
 *   lib/plan.ts:40                      "FREE"|"LITE"|"PRO"|"MAX"|"ULTRA"|"ADMIN"
 *   lib/plan-features.ts:23             "FREE"|"LITE"|"PRO"|"MAX"|"ULTRA"|"ADMIN"
 *   lib/creator/onboarding-roadmap-shared.ts:15  (as `CreatorPlan`)
 *   lib/stripe.ts:61                    "FREE"|"PRO"|"MAX"|"ULTRA"|"ADMIN"  ← ALREADY DRIFTED
 *
 * The fourth had silently gone stale: it was missing `LITE`. It survived
 * `tsc --noEmit` only because it had zero importers — i.e. the drift guard was
 * "nobody uses it", which is not a guard. That is the exact failure mode this
 * module removes.
 *
 * ═══ WHY A HAND-WRITTEN ARRAY AND NOT `Object.values(Plan)` ════════════════
 * `Plan` is a VALUE export of `@prisma/client`; importing it at runtime would
 * pull the Prisma client into every client bundle that renders a pricing card
 * (lib/plan-features.ts is imported by components/fable/DepthSection.tsx). So
 * the runtime list stays hand-written, and correctness is enforced at COMPILE
 * time, in BOTH directions:
 *
 *   · `satisfies readonly PrismaPlan[]` — nothing bogus can be added here.
 *   · {@link EVERY_PRISMA_PLAN_IS_A_PLAN_TIER} — a `Record<PrismaPlan, …>`, so
 *     adding a value to `enum Plan` in schema.prisma without adding it here is
 *     a compile error IN THIS FILE, naming the missing key.
 *
 * The import is `import type`, so it is fully erased — no runtime dependency on
 * @prisma/client, and this module stays safe for the Railway worker AND for
 * client components alike.
 *
 * ═══ WHAT THIS FILE DELIBERATELY DOES NOT DO ═══════════════════════════════
 * It does not unify the POLICY sets — `MAX_TIER_PLANS` / `PRO_TIER_PLANS`
 * (lib/plan.ts), `CREDIT_METERED_PLANS` (lib/credits/plans.ts),
 * `EDIT_REQUEST_ELIGIBLE_PLANS` (lib/editor/requests.ts). Those are genuinely
 * different questions ("which tiers unlock a Pro feature?", "which tiers are
 * credit-metered?") that happen to be answered with the same value type. Merging
 * them would couple unrelated decisions. Only the UNION of tier names is shared.
 */
import type { Plan as PrismaPlan } from "@prisma/client";

/**
 * Every plan tier, in ascending order of access.
 *
 * FREE  — unpaid. NOT a marketed V2 tier, but structurally load-bearing: it is
 *         what `effectivePlan` returns for a lapsed trial, and what
 *         `lib/team/provision.ts` puts provisioned coaching accounts on.
 * LITE  — Ripple V2 entry tier. NOT credit-metered (spec Q8); keeps auto-posting
 *         via Post-for-Me under the old plan-quota path.
 * PRO   — 100 credits/month (spec Q7). Scheduled posts hand off (spec Q4).
 * MAX   — 500 credits/month (spec Q7). Scheduled posts hand off (spec Q4).
 *         ULTRA folds into MAX at the entitlement level (spec Q5).
 * ULTRA — the legacy managed / done-for-you tier. RETAINED IN THE ENUM ON
 *         PURPOSE: removing an in-use Postgres enum value breaks every read of
 *         the column, and the ULTRA code paths (VA grid, script drop, Drive
 *         READY import) are still live. Production has 0 ULTRA users, so the
 *         customer-facing fold is a no-op.
 * ADMIN — staff/operator tier. Unlimited; never a billing tier.
 */
export const PLAN_TIERS = [
  "FREE",
  "LITE",
  "PRO",
  "MAX",
  "ULTRA",
  "ADMIN",
] as const satisfies readonly PrismaPlan[];

/** The canonical plan union. Every other module aliases THIS. */
export type PlanTier = (typeof PLAN_TIERS)[number];

/**
 * COMPILE-TIME EXHAUSTIVENESS GUARD — the half `satisfies` cannot express.
 *
 * `PLAN_TIERS satisfies readonly PrismaPlan[]` proves every entry is a real
 * plan. It does NOT prove the reverse: a value added to `enum Plan` in
 * schema.prisma but forgotten here would leave `PLAN_TIERS` a strict subset,
 * and every `Record<PlanTier, …>` in the codebase would silently stop covering
 * the new tier — which is precisely how a brand-new plan ends up unmetered.
 *
 * This `Record<PrismaPlan, PlanTier>` closes it: a missing key is a compile
 * error here, naming the tier. Exported (rather than a throwaway local) so it
 * is unmistakably load-bearing and no cleanup pass deletes it as dead code.
 */
export const EVERY_PRISMA_PLAN_IS_A_PLAN_TIER: Readonly<
  Record<PrismaPlan, PlanTier>
> = Object.freeze({
  FREE: "FREE",
  LITE: "LITE",
  PRO: "PRO",
  MAX: "MAX",
  ULTRA: "ULTRA",
  ADMIN: "ADMIN",
});

/**
 * Runtime guard for untrusted input (a query param, an admin form field, a
 * webhook payload). Case-SENSITIVE on purpose: the enum values are upper-case
 * and a lower-case `"lite"` reaching a `PLAN_LIMITS[plan]` lookup would return
 * `undefined` and throw at the `.postsPerDay` read, so it must be rejected here
 * rather than coerced.
 */
export function isPlanTier(value: unknown): value is PlanTier {
  return (
    typeof value === "string" && (PLAN_TIERS as readonly string[]).includes(value)
  );
}
