/**
 * Trial-end forced pricing decision gate.
 *
 * When a user's 7-day trial ends, the plan is NOT auto-downgraded and the
 * user is NOT charged. Instead the app blocks them until they make an
 * explicit choice on the pricing decision page (/pricing/decide):
 *   - Downgrade to Free  → plan = FREE,  trialDecisionMade = true
 *   - Continue with paid → Stripe checkout → plan = PRO/MAX, trialDecisionMade = true
 *
 * This module holds the single source of truth for "must this user decide?".
 * It is pure where possible so the rule can be unit-tested without a DB.
 */

/**
 * How many posts the trial includes before the decision is forced.
 *
 * Owner (V2): "the first 5 videos posting for free … after that it triggers the
 * decide page". The trial is therefore TWO budgets — 5 posts and 7 days —
 * and whichever runs out first ends it.
 *
 * The credit grant that funds those 5 videos is derived from this number, not
 * from a second hardcoded 5: see `TRIAL_GRANT_CREDITS` in
 * lib/credits/trial-grant.ts.
 */
export const TRIAL_FREE_POSTS = 5;

/**
 * How many EDITS the trial funds — and therefore how many an account may ever
 * have Ripple pay a human editor for while it is trial-funded.
 *
 * ═══ WHY THIS IS A SEPARATE CONSTANT FROM `TRIAL_FREE_POSTS` ═══════════════
 * They are the same NUMBER and they are not the same FACT, and the difference
 * is money. Owner (2026-08-08), verbatim: *"they get five posts autoposted for
 * free and auto-warm up and auto-edited. For the posting and warm up, that's
 * already included with my partnership but auto-editing is not. I'm going to
 * have to subsidize that."*
 *
 *   POSTS  cost Ripple NOTHING — the posting partnership covers them, and the
 *          budget exists only to end the trial (see `needsTrialDecision`).
 *   EDITS  cost Ripple REAL MONEY — a delivered edit accrues
 *          `EditorEarning.amountCents` to a human editor
 *          (`EDITOR_PAY_RATE_CENTS_V3` = 350, i.e. $3.50 a job). Five of them
 *          is $17.50 of liability against $0 of revenue, PER SIGNUP.
 *
 * `lib/credits/trial-grant.ts` used to derive BOTH halves of the grant from
 * `TRIAL_FREE_POSTS`, which read as if one number governed both. It does not:
 * re-pricing the free-post budget must never silently move the amount of real
 * cash the owner subsidises. Splitting them makes the subsidised quantity a
 * thing that can be changed — and, more importantly, MEASURED — on its own.
 *
 * ⚠️ THE GRANT IS NOT THE CAP. Credits are fungible and they ROLL OVER, so a
 * balance can exceed the trial grant (the nightly cycle driver, a top-up, an
 * operator grant) and 25 credits buys SIX edits, not five-posts-and-five-edits.
 * A budget the user can re-spend on the expensive action is not a bound on the
 * expensive action. `lib/editor/trial-subsidy.ts` enforces THIS constant
 * directly, in units of edits, so the dollar exposure of one trial account is
 * fixed no matter what the balance says.
 */
export const TRIAL_FREE_EDITS = 5;

/** Minimal user shape needed to evaluate the trial gate. */
export interface TrialGateUser {
  plan: string;
  stripeSubscriptionId: string | null;
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
  /**
   * Posts made during the trial (`User.trialPostsUsed`, incremented by
   * `incrementPostUsage` in lib/plan.ts).
   *
   * ⚠️ OPTIONAL ON PURPOSE. A dozen call sites build a `TrialGateUser` from a
   * Prisma `select` (`EFFECTIVE_PLAN_SELECT`, `CREDIT_EFFECTIVE_PLAN_SELECT`,
   * lib/va, lib/team, lib/scheduling …) and most of them do not select this
   * column. Making it REQUIRED would not make those call sites correct — it
   * would only make them not compile. Absent reads as 0, i.e. exactly today's
   * date-only behaviour, so a caller that has not opted in is unchanged rather
   * than newly wrong. Add the column to a caller's `select` to opt it in.
   */
  trialPostsUsed?: number | null;
}

/**
 * Returns true when the user must be force-redirected to the pricing
 * decision page before they can use the rest of the app.
 *
 * The user must have a trial at all (`trialEndsAt` set), must not have decided
 * yet, and must have no real paid subscription. Given that, EITHER budget
 * running out fires the gate — whichever happens first:
 *   - USAGE: `trialPostsUsed >= TRIAL_FREE_POSTS` (the 5 free videos), or
 *   - TIME:  `trialEndsAt` is in the past.
 *
 * Both triggers, not one: an account that signs up and sits idle for a month
 * still gets asked to decide, and an account that burns its 5 videos on day one
 * does not get six more days of free posting.
 *
 * A user on a real Stripe subscription (`stripeSubscriptionId` starting with
 * "sub_") has already committed to a paid plan — they are never gated. The
 * "admin-override" sentinel is likewise treated as a real subscription so
 * manually-granted Pro/Admin accounts are never gated.
 *
 * `plan` is intentionally not part of the condition: an expired trial keeps
 * `plan: "MAX"` (no auto-downgrade), so gating must key off the trial dates
 * and the decision flag, not the plan value.
 */
export function needsTrialDecision(
  user: TrialGateUser,
  now: Date = new Date(),
): boolean {
  if (user.trialDecisionMade) return false;

  // A real paid subscription, or the admin-override sentinel, means the user
  // is committed — never gate them, regardless of trial dates.
  if (user.stripeSubscriptionId) return false;

  // ADMIN plan is granted manually and never trial-gated.
  if (user.plan === "ADMIN") return false;

  // No trial date at all → nothing to expire, nothing to decide. Checked BEFORE
  // the post count on purpose: a coaching / team-provisioned account never had a
  // trial (lib/team/provision.ts sets no `trialEndsAt`), so however many posts it
  // makes, there is no trial for it to have used up.
  if (!user.trialEndsAt) return false;

  // USAGE trigger — the 5 free videos are spent. Absent column reads as 0.
  if ((user.trialPostsUsed ?? 0) >= TRIAL_FREE_POSTS) return true;

  // TIME trigger — the 7 days are up.
  const trialExpired = user.trialEndsAt.getTime() <= now.getTime();
  return trialExpired;
}

/**
 * ═══ IS THIS ACCOUNT RUNNING ON FREE-TRIAL MONEY RIGHT NOW? ════════════════
 *
 * The predicate behind everything the owner subsidises. It answers exactly one
 * question — "is this user's paid-tier access being funded by Ripple rather
 * than by the user?" — and it is deliberately NOT the same question as
 * `needsTrialDecision`, which asks whether the trial is OVER.
 *
 * TRUE iff BOTH hold:
 *   1. NO subscription id at all. Any truthy value counts as committed: a real
 *      `sub_...`, the `admin-override` sentinel, `dual-account-max`. This is the
 *      SAME truthiness test `needsTrialDecision` uses two functions up, on
 *      purpose — a comped or operator-granted account is somebody's deliberate
 *      decision, not a free trial, and must never be metered as one.
 *   2. `trialEndsAt` is set and still in the FUTURE. Mirrors the `isTrialActive`
 *      idiom in lib/plan.ts and lib/credits/effective-plan.ts, including its
 *      truthiness check, so an ABSENT field reads as "no trial" rather than
 *      throwing.
 *
 * ⚠️ `trialDecisionMade` IS DELIBERATELY NOT READ, and that is not an omission.
 * `POST /api/pricing/decision/free` sets `trialDecisionMade = true` and leaves
 * `trialEndsAt` alone, so a creator who downgrades on day 2 still resolves to
 * MAX for the rest of the window (`resolveEffectivePlan`: `needsTrialDecision`
 * is false, `trialActive` is true → MAX). They are STILL spending Ripple's
 * money, and reading the decision flag here would quietly exempt precisely the
 * cohort that has already told us it will never pay.
 *
 * ⚠️ AND IT IS NOT `effectivePlan(...) === "MAX"` EITHER. A stored-MAX account
 * with no subscription and no trial (`lib/team/provision.ts` provisions exactly
 * that shape) resolves to MAX and is NOT trial-funded — nobody is subsidising a
 * seat the operator handed out on purpose.
 *
 * PURE, like the rest of this module: `now` is injected, nothing is read.
 */
export interface TrialFundedUser {
  /** Any truthy value ⇒ committed ⇒ NOT trial-funded. See above. */
  stripeSubscriptionId: string | null;
  trialEndsAt: Date | null;
}

export function isTrialFunded(
  user: TrialFundedUser,
  now: Date = new Date(),
): boolean {
  if (user.stripeSubscriptionId) return false;
  // TRUTHINESS, not `!== null` — an absent column must read as "no trial",
  // exactly as `needsTrialDecision` and `resolveEffectivePlan` both do.
  if (!user.trialEndsAt) return false;
  return user.trialEndsAt.getTime() > now.getTime();
}
