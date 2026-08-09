/**
 * Hyper Credits — WHICH PLANS ARE CREDIT-METERED, AND FOR HOW MUCH.
 *
 * Owner spec Q8 (verbatim: "LITE isn't credit-metered at all"), and the
 * 2026-08-08 pricing ladder, which RE-DERIVED the allotments Q7 had set by hand
 * ("lite is 0, pro 100, max 500" → LITE 0, PRO 90, MAX 190). See
 * {@link MONTHLY_CREDIT_ALLOTMENT} for the arithmetic and why it changed.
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
 * CUSTOMER MIGRATION a later unit. Metering ULTRA at MAX's allotment today would BE
 * part of that migration, performed early and invisibly — and ULTRA is the
 * managed/done-for-you tier where Ripple's own VAs post on the customer's
 * behalf, so it is exactly the tier most likely to exhaust a MAX allotment.
 * Leaving it unmetered preserves today's behaviour for a live paying managed
 * customer; the tier-restructure unit flips it to MAX when it actually migrates
 * those rows. The owner gave three numbers for three tiers and did not name
 * ULTRA, so this is an inference, not an instruction.
 */
export const CREDIT_METERED_PLANS = ["PRO", "MAX"] as const;

export type CreditMeteredPlan = (typeof CREDIT_METERED_PLANS)[number];

/**
 * Monthly allotment per metered plan.
 *
 * ═══ FINAL 2026-08-08 NUMBERS. DERIVED FROM REAL COSTS, NOT CHOSEN ═════════
 * They REPLACE spec Q7's "lite is 0, pro 100, max 500" (2026-07-30). Q7 was
 * written before a credit had a cash value, before the partner's costs were
 * known, and while API posting was still metered. All three changed.
 *
 *   what the owner pays        premium post (warmup+post)  $1.20   (partner)
 *                              boosted campaign            $25.00 / month
 *                              an edit                     $3.50   (editor —
 *                                EDITOR_PAY_RATE_CENTS_V3, lib/editor/earnings.ts)
 *   what a credit buys         premium post     = 2 credits  →  $0.600 / credit
 *                              edit             = 4 credits  →  $0.875 / credit
 *                              boosted campaign = 50 credits →  $0.500 / credit
 *
 * ⚠️ SIZED AGAINST THE **WORST CASE**, WHICH IS EDITING. Credits are fungible,
 * so the binding constraint is a customer who spends the entire allotment on
 * edits at $0.875/credit — the most expensive credit in the table. Sizing
 * against the cheaper actions would price the plan for the behaviour we hope
 * for instead of the behaviour we sold:
 *
 *   PRO  $149 − $25  (1 included boosted campaign) − 90 × $0.875  = **$45**
 *        → a 30% FLOOR; ~46% on realistic usage (a mix, not all edits)
 *   MAX  $349 − $75  (3 included boosted campaigns) − 190 × $0.875 = **$108**
 *        → a 31% FLOOR; ~45% realistic
 *
 * What the allotments actually buy, for a human reading a pricing page:
 *   PRO   90 credits = 15 fully-premium videos (2 post + 4 edit = 6 each)
 *                    OR 22 edits OR 45 premium posts
 *   MAX  190 credits = 31 fully-premium videos OR 47 edits OR 95 premium posts
 *
 * ⚠️ THE INCLUDED BOOSTED CAMPAIGNS ARE SUBTRACTED BEFORE THE CREDITS, and that
 * ordering is the arithmetic, not presentation: a bundled campaign is $25/month
 * of cost the plan carries whether or not the customer spends a single credit.
 * Re-bundling or un-bundling one moves the floor by 17 points on PRO. See
 * lib/plan/boosted-campaigns.ts, where the inclusion counts live.
 *
 * ⚠️ A CREDIT IS NOT A POST. The API rail — Post-for-Me, every plan — costs NO
 * credits at all and is bounded only by `PLAN_LIMITS[plan].postsPerDay` (40/60/
 * 100). These credits buy PREMIUM posts, EDITS and EXTRA BOOSTED CAMPAIGNS. A
 * reader who divides the allotment by a post price to sanity-check a tier's
 * volume is reading the wrong rail.
 *
 * ═══ 📌 A KNOWN, UNTAKEN LEVER — RECORDED SO IT IS A DECISION ══════════════
 * Repricing a PREMIUM_POST from 2 credits to 3 would take that action from 40%
 * to 60% margin and lift PRO's FLOOR from 30% to ~36%, without touching editing
 * or the allotments. The owner considered it and kept 2 (2026-08-08). It is
 * written down here, with its arithmetic, so that leaving it at 2 reads as a
 * choice rather than as something nobody noticed. Also in
 * docs/plans/ripple-v2-spec-decisions.md.
 *
 * There is NO `LITE: 0` entry, on purpose — see the file header. A `Record`
 * covering only the metered plans makes "what is LITE's allotment?" a type
 * error rather than a plausible-looking zero.
 */
export const MONTHLY_CREDIT_ALLOTMENT: Readonly<Record<CreditMeteredPlan, number>> =
  Object.freeze({
    PRO: 90,
    MAX: 190,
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
