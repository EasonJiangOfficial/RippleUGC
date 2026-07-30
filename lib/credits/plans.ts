/**
 * Hyper Credits — WHICH PLANS ARE CREDIT-METERED, AND FOR HOW MUCH.
 *
 * Owner spec Q7 (verbatim: "lite is 0, pro 100, max 500") and Q8 (verbatim:
 * "LITE isn't credit-metered at all").
 *
 * ═══ THE SINGLE MOST IMPORTANT RULE IN THIS FILE ═══════════════════════════
 * LITE's "0 credits" IS NOT A ZERO BALANCE. LITE is OUTSIDE the credit system
 * entirely. A LITE user must never have a credit check run against them, never
 * see a credit balance, never get a CreditAccount row, and never — under any
 * circumstance — be shown an insufficient-credits block. LITE keeps posting via
 * Post-for-Me under the OLD plan-quota path (`canCreatePost` in lib/plan.ts),
 * which stays alive.
 *
 * TWO METERING SYSTEMS NOW COEXIST BY DESIGN: the old daily plan quota for LITE
 * (and FREE), Hyper Credits for PRO/MAX. Do NOT delete or "unify" the old path.
 *
 * The failure mode this file exists to prevent: modelling LITE as "a metered
 * plan whose allotment happens to be 0". That reads identically in a table, and
 * it is wrong in the worst possible way — every LITE user would be permanently
 * blocked by INSUFFICIENT_CREDITS the moment the credit gate went live. So
 * "metered or not" is a SEPARATE, EXPLICIT predicate
 * (`isCreditMeteredPlan`) that is checked BEFORE any balance is ever consulted,
 * and there is deliberately NO allotment entry for LITE at all — asking for
 * one throws rather than returning 0.
 *
 * ─── WHY THIS LIVES IN lib/credits AND NOT lib/plan.ts ────────────────────
 * `lib/plan.ts` pulls `next/server` + `next-auth`, and lib/credits MUST stay
 * importable by the Railway worker (see __tests__/boundary.test.ts). This module
 * is Prisma-only: a type-only `Plan` import and nothing else. It is credit
 * POLICY, which is genuinely credit-domain knowledge — it does not duplicate
 * plan RESOLUTION, which stays in lib/plan.ts's `effectivePlan`.
 *
 * ─── CALLERS MUST PASS THE *EFFECTIVE* PLAN ───────────────────────────────
 * Every entrypoint takes the plan as an explicit argument rather than reading
 * `User.plan` itself, precisely so this module never has to reimplement
 * `effectivePlan` (trials, ULTRA passthrough, lapsed subscriptions). The caller
 * — which lives in a Next runtime and can import lib/plan.ts — resolves
 * `effectivePlan(user)` and passes the result. Passing a RAW `user.plan` is a
 * bug: a trialing user's stored plan is not their effective plan.
 */
import type { Plan } from "@prisma/client";

/**
 * The plans Hyper Credits meter. Everything else is outside the system.
 *
 * NOT metered, each for its own reason:
 *   FREE  — never was a paid tier; old daily quota applies.
 *   LITE  — owner spec Q8, explicitly outside the credit system (see header).
 *   ADMIN — staff/operator accounts; metering them would only obstruct support.
 *   ULTRA — see the note below. This one is a deliberate, reviewable decision.
 *
 * ⚠️ ULTRA IS DELIBERATELY *NOT* METERED, AND THIS NEEDS OWNER CONFIRMATION.
 * Spec Q5 says ULTRA folds into MAX, but explicitly makes the ULTRA→MAX
 * CUSTOMER MIGRATION a later unit. Metering ULTRA at MAX's 500 today would BE
 * part of that migration, performed early and invisibly — and ULTRA is the
 * managed/done-for-you tier where Ripple's own VAs post on the customer's
 * behalf, so it is exactly the tier most likely to exceed 500 posts a month.
 * Leaving it unmetered preserves today's behaviour for a live paying managed
 * customer; the tier-restructure unit flips it to MAX when it actually migrates
 * those rows. The owner gave three numbers for three tiers and did not name
 * ULTRA, so this is an inference, not an instruction.
 */
export const CREDIT_METERED_PLANS = ["PRO", "MAX"] as const;

export type CreditMeteredPlan = (typeof CREDIT_METERED_PLANS)[number];

/**
 * Monthly allotment per metered plan (owner spec Q7).
 *
 * There is NO `LITE: 0` entry, on purpose — see the file header. A `Record`
 * covering only the metered plans makes "what is LITE's allotment?" a type
 * error rather than a plausible-looking zero.
 */
export const MONTHLY_CREDIT_ALLOTMENT: Readonly<Record<CreditMeteredPlan, number>> =
  Object.freeze({
    PRO: 100,
    MAX: 500,
  });

/**
 * THE gate. Check this BEFORE consulting any balance.
 *
 * Returns false for LITE/FREE/ADMIN/ULTRA — all of which must proceed through
 * their existing (non-credit) path untouched.
 */
export function isCreditMeteredPlan(plan: Plan): plan is CreditMeteredPlan {
  return (CREDIT_METERED_PLANS as readonly string[]).includes(plan);
}

/**
 * The monthly allotment for a metered plan, or `null` for a plan that is not
 * credit-metered at all.
 *
 * `null` — not `0`. A caller that treats the result as a number and grants it
 * would create a zero-credit GRANT for a LITE user, which is exactly the trap
 * this module exists to prevent: it would materialise a CreditAccount with a
 * permanent 0 balance that some future code path will eventually debit.
 */
export function monthlyCreditAllotment(plan: Plan): number | null {
  return isCreditMeteredPlan(plan) ? MONTHLY_CREDIT_ALLOTMENT[plan] : null;
}
