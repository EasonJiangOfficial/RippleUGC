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
import { isTrialFunded, type TrialFundedUser } from "@/lib/trial-gate";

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
 *   what the owner pays        premium post, PER PLATFORM  $0.20   (partner —
 *                                unchanged since 2026-08-11's correction from a
 *                                mistaken flat $1.20/post; see
 *                                lib/credits/rates.ts v3, 2026-08-12, which
 *                                priced PREMIUM_POST per platform at 0.5
 *                                credits instead of flat)
 *                              boosted campaign            $25.00 / month
 *                              an edit                     $3.50   (editor —
 *                                EDITOR_PAY_RATE_CENTS_V3, lib/editor/earnings.ts)
 *   what a credit buys         premium post     = 0.5 credits/platform → $0.40 / credit (CONSTANT — was a
 *                                                                          $0.265–$0.40 RANGE under the old flat 2-credit price)
 *                              edit             = 4 credits  →  $0.875 / credit
 *                              boosted campaign = 30 credits →  $0.167 / credit
 *                                (v3, owner 2026-08-26; was 50 credits → $0.500)
 *
 * ⚠️ SIZED AGAINST THE **WORST CASE**, WHICH IS EDITING. Credits are fungible,
 * so the binding constraint is a customer who spends the entire allotment on
 * edits at $0.875/credit — the most expensive credit in the table. Sizing
 * against the cheaper actions would price the plan for the behaviour we hope
 * for instead of the behaviour we sold:
 *
 *   PRO  $149 − $25  (1 included boosted campaign) − 90 × $0.875  = **$45**
 *        → a 30% FLOOR; ~49% on realistic usage (a mix, not all edits)
 *   MAX  $349 − $75  (3 included boosted campaigns) − 190 × $0.875 = **$108**
 *        → a 31% FLOOR; ~47% realistic
 *
 * ⚠️ THE FLOOR DID NOT MOVE WHEN THE POST COST WAS CORRECTED, AND THAT IS THE
 * WHOLE POINT OF SIZING AGAINST EDITING. Discovering on 2026-08-11 that a
 * premium post costs $0.53 rather than $1.20 improved the REALISTIC figures by
 * ~3 points and left both FLOORS untouched at 30/31% — because the floor is
 * defined by an all-edits customer, and editing did not change. Anyone hoping a
 * cheaper post buys room for a bigger allotment should read that twice: it does
 * not. The allotment is capped by `EDIT`, and only an `EDIT` reprice moves it.
 *
 * What the allotments actually buy, for a human reading a pricing page:
 *   PRO   90 credits = 20 fully-premium single-platform videos (0.5 post +
 *                    4 edit = 4.5 each) OR 22 edits OR 180 single-platform
 *                    premium posts (fewer if posting to more than one)
 *   MAX  190 credits = 42 fully-premium single-platform videos OR 47 edits
 *                    OR 380 single-platform premium posts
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
 * ═══ 📌 THE KNOWN LEVERS — RECORDED SO LEAVING THEM IS A DECISION ══════════
 * ⚠️ 2026-08-12 UPDATE — PREMIUM_POST'S LEVER CHANGED SHAPE, NOT JUST NUMBER.
 * Rate table v3 (owner: "0.5 credits for each platform so when they de-select
 * platforms to post on, it charges them less") replaced the flat 2-credit
 * charge with 0.5 credits PER PLATFORM. Margin on that action is now a
 * CONSTANT 60% at every fan-out (was a 74%-typical/60%-worst RANGE under the
 * flat price — see lib/credits/rates.ts's header) — so "reprice PREMIUM_POST"
 * is no longer a single lever that trades off against a fan-out ceiling; it
 * moves the SAME percentage at every platform count. Neither allotment nor
 * either floor changed: 90/4 and 190/4 (the all-edits worst case) are
 * unaffected by anything about PREMIUM_POST's shape.
 *
 * The one lever that still exists, unchanged from before:
 *
 *   EDIT 4 → 5           takes editing from 12.5% to 30% — the only genuinely
 *                        thin item in the table, and the one that caps every
 *                        allotment. Would raise the ceiling that holds a ~31%
 *                        floor from 90 → 124 credits (PRO) and 190 → 267 (MAX).
 *                        Costs the customer $1 more per edit; the editor's
 *                        $3.50 is unaffected either way.
 *
 * The owner reviewed the corrected costs on 2026-08-11 and chose to change
 * NOTHING about EDIT or the allotments; the 2026-08-12 per-platform change to
 * PREMIUM_POST is a proportional-pricing feature, not a margin lever, and left
 * both floors exactly where they were. Recorded with the arithmetic so that
 * holding still reads as a decision rather than an oversight. Also in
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
 * Is this PLAN TIER credit-metered? Check before consulting any balance.
 *
 * Returns false for LITE/FREE/ADMIN/ULTRA — all of which must proceed through
 * their existing (non-credit) path untouched.
 *
 * ⚠️ THIS IS NO LONGER THE WHOLE GATE — see {@link isCreditMeteredUser}. A
 * TRIALING creator resolves to MAX, so this returns true for them and they are
 * nonetheless outside the credit system. Prefer the user-level predicate on any
 * path that has the user's trial columns; this one remains correct for the
 * narrow question it asks and is what the user-level predicate is built from.
 */
export function isCreditMeteredPlan(plan: Plan): plan is CreditMeteredPlan {
  return (CREDIT_METERED_PLANS as readonly string[]).includes(plan);
}

/**
 * ═══ THE REAL GATE: IS *THIS ACCOUNT* CREDIT-METERED RIGHT NOW? ════════════
 *
 * `isCreditMeteredPlan` asks about a TIER. This asks about a USER, and the two
 * differ on exactly one cohort — the free trial.
 *
 * Owner, 2026-08-13: *"honestly just dont even do credits for the trial"*. A
 * trialing creator resolves to MAX (`effectivePlan` / `resolveEffectivePlan`)
 * because MAX is the ENTITLEMENT they get, and MAX is credit-metered — so
 * without this predicate, deleting the trial credit grant would leave every
 * trialing account metered at MAX with a ZERO balance and `debitCredits` would
 * refuse their very FIRST post. The trial would be free in name and a paywall
 * in practice. That is the precise failure the file header describes for LITE
 * ("modelling LITE as a metered plan whose allotment happens to be 0"), and the
 * trial is now the second tenant of the same rule.
 *
 * TRUE requires BOTH: a metered tier AND not currently trial-funded.
 *
 * ⚠️ TRIAL STATE WINS OVER TIER, NOT THE OTHER WAY ROUND. `isTrialFunded`
 * (lib/trial-gate.ts) is itself false for any account with a truthy
 * `stripeSubscriptionId` — a real `sub_`, the `admin-override` sentinel,
 * `dual-account-max` — so a comped or converted account is metered normally and
 * only a genuinely unpaid, in-window trial is exempted.
 *
 * ⚠️ ENTITLEMENT IS DELIBERATELY UNTOUCHED. This does NOT change what plan a
 * trialing user resolves to; they keep MAX everywhere MAX means features. The
 * ONLY thing it changes is whether money is counted, which is what the owner
 * removed. Making the trial resolve to LITE instead would have been a smaller
 * diff and would have silently stripped the features the trial is selling.
 *
 * The `@/lib/trial-gate` import is the same single exception `effective-plan.ts`
 * and `cycle-driver.ts` already take: that module is genuinely pure (zero
 * imports), so it carries nothing across the Railway worker boundary that
 * `__tests__/boundary.test.ts` enforces.
 */
export interface CreditMeteredUser extends TrialFundedUser {
  /** The user's EFFECTIVE plan — never the raw `User.plan` column. */
  plan: Plan;
}

export function isCreditMeteredUser(
  user: CreditMeteredUser,
  now: Date = new Date(),
): boolean {
  if (isTrialFunded(user, now)) return false;
  return isCreditMeteredPlan(user.plan);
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
