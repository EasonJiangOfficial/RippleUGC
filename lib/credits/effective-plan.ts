/**
 * Hyper Credits — WORKER-SAFE effective-plan resolution.
 *
 * ═══ WHY THIS FILE EXISTS AT ALL ═══════════════════════════════════════════
 * Every credit entrypoint takes the user's **EFFECTIVE** plan as an argument
 * (see lib/credits/plans.ts) precisely so the engine never has to reimplement
 * plan resolution. That works when the caller is a Next.js route: it imports
 * `effectivePlan` from `lib/plan.ts` and passes the result down.
 *
 * It does NOT work for `lib/scheduling/`, which is the credit gate's real call
 * site and which the RAILWAY WORKER imports. `lib/plan.ts` pulls `next/server`
 * AND `next-auth` (lib/plan.ts:13-15), so importing it there would break the
 * worker — that is exactly the boundary
 * `lib/scheduling/__tests__/import-boundary.test.ts` and
 * `lib/credits/__tests__/boundary.test.ts` both enforce.
 *
 * So the scheduling layer needs a resolution it can call with no session and no
 * Next runtime: given a `userId` and a Prisma client, what plan does the credit
 * system meter this user on?
 *
 * ═══ THIS IS A MIRROR, AND MIRRORS DRIFT ═══════════════════════════════════
 * `resolveEffectivePlan` reproduces `lib/plan.ts:150 effectivePlan` exactly. It
 * is NOT allowed to develop its own opinion: `effectivePlan` is the product's
 * definition of a user's tier and this is only a re-expression of it that a
 * plain Node process can load.
 *
 * The drift risk is real and it is guarded, not hoped away:
 * `__tests__/effective-plan.test.ts` imports BOTH this function and the real
 * `effectivePlan` and asserts they agree across an exhaustive matrix of
 * (plan x trial state x subscription x decision). Change one without the other
 * and that suite goes red naming the disagreeing input.
 *
 * The one dependency, `@/lib/trial-gate`, is deliberate: it is a genuinely PURE
 * module (zero imports), so sharing it means `needsTrialDecision` — the subtle
 * half of the rule — is not duplicated at all. Only the four-line branch around
 * it is.
 *
 * ═══ WHY NOT PASS THE PLAN ON THE INTENT AND BE DONE ═══════════════════════
 * The intent DOES carry an optional plan, and every Vercel route supplies it
 * (they already load `EFFECTIVE_PLAN_SELECT` for other reasons). This is the
 * fallback for the call sites that cannot: `worker/index.ts`'s Drive
 * watch-folder poller has no session and no `lib/plan.ts` access, and a credit
 * gate that silently skipped those rows would hand out free posts. Resolving
 * from the database is the fail-CLOSED option; "no plan supplied ⇒ don't
 * charge" is the fail-open one.
 *
 * WORKER BOUNDARY: Prisma + `@/lib/trial-gate` only. Nothing else, ever.
 */
import type { Plan as DbPlan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { planTierFromDb, type PlanTier as Plan } from "@/lib/plan-tiers";
import { needsTrialDecision } from "@/lib/trial-gate";
import type { PrismaTx } from "./tx";

/**
 * The exact fields the rule reads. Mirrors `EFFECTIVE_PLAN_SELECT`
 * (lib/plan.ts:143) field-for-field — an omitted `stripeSubscriptionId` would
 * read as "no subscription" and wrongly downgrade a PAYING user, which is why
 * the select is a named constant on both sides rather than an inline object.
 */
export const CREDIT_EFFECTIVE_PLAN_SELECT = {
  plan: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
} as const;

export interface CreditEffectivePlanUser {
  /** The RAW column — may still hold the ULTRA tombstone; narrowed on the way out. */
  plan: DbPlan;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
}

/**
 * The worker-safe mirror of `effectivePlan` (lib/plan.ts:150).
 *
 * Kept line-for-line comparable with the original on purpose — the comments
 * below are the original's reasoning, not a re-derivation:
 *   - ADMIN and ULTRA are operator-granted and never trial-downgraded.
 *   - Registration sets `plan = "MAX"` and NEVER auto-downgrades it, so a user
 *     who owes a trial decision must resolve to FREE or an expired trial keeps
 *     free MAX access everywhere.
 *   - An ACTIVE trial resolves to MAX regardless of the stored column.
 */
export function resolveEffectivePlan(
  user: CreditEffectivePlanUser,
  now: Date = new Date(),
): Plan {
  // Mirrors `effectivePlan` (lib/plan.ts): narrow the raw column FIRST, so the
  // ULTRA tombstone spec Q17 left in the Postgres enum resolves to MAX and is
  // then subject to the trial rules like any other MAX row. ADMIN alone is the
  // operator tier that passes through untouched.
  const plan = planTierFromDb(user.plan);
  if (plan === "ADMIN") return plan;
  if (needsTrialDecision(user, now)) return "FREE";
  // ⚠️ TRUTHINESS, not `!== null` — this line is a MIRROR of `isTrialActive`
  // (lib/plan.ts:123-127), whose body is `if (!trialEndsAt) return false`.
  // `!== null` was a silent divergence: it agrees with the original on every
  // value the TYPE admits (`Date | null`), and CRASHES on an ABSENT field where
  // the original returns false. That is not hypothetical — `loadEffectivePlan`
  // is now reached from the credit seam in `PATCH /api/posts/[id]`, so any
  // caller handing over a partially-selected user turns a plan read into a
  // 500. A mirror that only matches the original on well-formed input is not a
  // mirror; `needsTrialDecision` above already uses this exact idiom.
  const trialActive = Boolean(user.trialEndsAt) && user.trialEndsAt!.getTime() > now.getTime();
  return trialActive ? "MAX" : plan;
}

/**
 * Read a user's effective plan through an arbitrary Prisma client.
 *
 * @param client pass the CALLER'S transaction when one is open, so the plan is
 *   read in the same snapshot as the row being charged for. Defaults to the
 *   shared client for the (rare) untransacted caller.
 * @returns `null` ONLY when the user row does not exist. Callers on a billable
 *   path must treat that as fail-CLOSED (refuse), never as "not metered" — a
 *   missing user is a bug or a race, not a free tier.
 */
export async function loadEffectivePlan(
  userId: string,
  client: PrismaTx = prisma,
  now: Date = new Date(),
): Promise<Plan | null> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: CREDIT_EFFECTIVE_PLAN_SELECT,
  });
  if (!user) return null;
  return resolveEffectivePlan(user, now);
}
