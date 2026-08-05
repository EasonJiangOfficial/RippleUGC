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
