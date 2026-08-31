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

/** Minimal user shape needed to evaluate the trial gate. */
export interface TrialGateUser {
  plan: string;
  stripeSubscriptionId: string | null;
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
}

/**
 * Returns true when the user must be force-redirected to the pricing
 * decision page before they can use the rest of the app.
 *
 * The gate fires only when ALL of these hold:
 *   - the trial has actually expired (`trialEndsAt` in the past), and
 *   - the user has not yet made a decision (`trialDecisionMade` is false), and
 *   - the user has no real paid subscription.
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

  // No trial date at all → nothing to expire, nothing to decide.
  if (!user.trialEndsAt) return false;

  const trialExpired = user.trialEndsAt.getTime() <= now.getTime();
  return trialExpired;
}

/**
 * ═══ THE TRIAL'S ONE NUMBER ════════════════════════════════════════════════
 * Seven days. `lib/stripe.ts` derives `TRIAL_DURATION_MS` from this, and
 * `app/trial-copy.ts` derives every user-facing string from it, so the clock
 * the gate enforces and the promise the pages make cannot drift apart. That
 * drift is the exact bug #1423 was opened to fix; see the ruling history in
 * `app/trial-copy.ts`.
 */
export const TRIAL_DAYS = 7;
