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
 *   · {@link PRISMA_PLAN_TO_TIER} — a `Record<PrismaPlan, PlanTier>`, so adding
 *     a value to `enum Plan` in schema.prisma without deciding which app-level
 *     tier it maps to is a compile error IN THIS FILE, naming the missing key.
 *
 * ═══ WHY THE MAP IS NOT THE IDENTITY (spec Q17) ════════════════════════════
 * `PLAN_TIERS` is deliberately a STRICT SUBSET of the Prisma enum. `ULTRA` was
 * deleted as a product tier (spec Q17) but survives in the Postgres enum as an
 * unreachable tombstone, because Postgres cannot `ALTER TYPE … DROP VALUE` in
 * place. So the two lists can no longer be the same list, and the relationship
 * between them is a TOTAL MAPPING rather than an equality:
 *
 *   every DB plan  →  exactly one app tier        (PRISMA_PLAN_TO_TIER)
 *   ULTRA          →  MAX                          (spec Q5 migration target)
 *
 * The payoff is that `plan === "ULTRA"` is now a COMPILE ERROR anywhere the
 * static type is `PlanTier` — which is how ULTRA's ~1150 references were made
 * mechanically findable instead of grep-findable.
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
 * ADMIN — staff/operator tier. Unlimited; never a billing tier.
 *
 * `ULTRA` is ABSENT ON PURPOSE — spec Q17 deleted it as a product tier and
 * re-implemented its entitlements in PRO and MAX. It still exists in the
 * Postgres enum as a tombstone; see {@link PRISMA_PLAN_TO_TIER}.
 */
export const PLAN_TIERS = [
  "FREE",
  "LITE",
  "PRO",
  "MAX",
  "ADMIN",
] as const satisfies readonly PrismaPlan[];

/** The canonical plan union. Every other module aliases THIS. */
export type PlanTier = (typeof PLAN_TIERS)[number];

/**
 * COMPILE-TIME TOTALITY GUARD — the half `satisfies` cannot express, and the
 * runtime narrowing from "what the database can hold" to "what the app models".
 *
 * `PLAN_TIERS satisfies readonly PrismaPlan[]` proves every entry is a real
 * plan. It does NOT prove the reverse: a value added to `enum Plan` in
 * schema.prisma but forgotten here would leave the new tier unmapped, and every
 * `Record<PlanTier, …>` in the codebase would silently stop covering it — which
 * is precisely how a brand-new plan ends up unmetered.
 *
 * This `Record<PrismaPlan, PlanTier>` closes it: a missing key is a compile
 * error here, naming the tier. Exported (rather than a throwaway local) so it
 * is unmistakably load-bearing and no cleanup pass deletes it as dead code.
 *
 * ⚠️ `ULTRA: "MAX"` IS NOT A TYPO. Spec Q17 deleted ULTRA; spec Q5 names MAX as
 * the migration target for the (zero) existing ULTRA customers. The row exists
 * so that a legacy `ULTRA` byte still sitting in the column — which the data
 * migration should have rewritten, but which we must handle if it has not yet
 * run, or if a stale replica serves one — resolves to the tier that carries the
 * same entitlements, rather than crashing a `PLAN_LIMITS[plan]` lookup with
 * `undefined`. It is a tombstone translation, never a live product tier.
 */
export const PRISMA_PLAN_TO_TIER: Readonly<Record<PrismaPlan, PlanTier>> =
  Object.freeze({
    FREE: "FREE",
    LITE: "LITE",
    PRO: "PRO",
    MAX: "MAX",
    // Tombstone — see the warning above. Q17 deleted the tier, Q5 sends its
    // customers to MAX.
    ULTRA: "MAX",
    ADMIN: "ADMIN",
  });

/**
 * Narrow a RAW DATABASE plan (the Prisma enum, which still contains the ULTRA
 * tombstone) to the app-level {@link PlanTier} union.
 *
 * Call this at the boundary — immediately after reading `User.plan` — so that
 * everything downstream holds a `PlanTier` and `plan === "ULTRA"` is a compile
 * error rather than a plausible-looking branch a future reader will trust.
 *
 * Total by construction: {@link PRISMA_PLAN_TO_TIER} is a `Record` over the
 * whole Prisma enum, so there is no `undefined` case and no default branch.
 */
export function planTierFromDb(plan: PrismaPlan): PlanTier {
  return PRISMA_PLAN_TO_TIER[plan];
}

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
