/**
 * THE TRIAL'S USER-FACING WORDS — ONE SOURCE, SO THEY CANNOT DISAGREE AGAIN.
 *
 * ═══ RULING HISTORY — READ BOTH ENTRIES BEFORE CHANGING THIS FILE ══════════
 *
 * 2026-08-15 — FIVE POSTED VIDEOS, NO CLOCK. Owner, verbatim: *"for trial
 *   contradctions fix them it should be 5 free psots"*. Shipped as
 *   `a83aec3d4` / PR #1423 ("Trial is five posted videos, not seven days").
 *   That commit created this module, deleted the day clock from
 *   `lib/trial-gate.ts`, derived a budget from settled `ScheduledPost` rows,
 *   and pinned the rule with `lib/__tests__/trial-is-five-posts.test.ts`.
 *   The contradiction it fixed was real and is the reason this file exists at
 *   all: `app/page.tsx` said *"Not a countdown"* in one section and *"7-day
 *   free trial"* in four others, `/pricing` said *"Start free on Max for 7
 *   days"*, and the support bot promised *"7 days of full Max access"* — five
 *   hand-typed claims, while the code enforced a sixth thing.
 *
 * 2026-08-29 — REVERTED TO THE SEVEN-DAY CLOCK, FOR PRODUCTION ONLY. Owner,
 *   verbatim: *"revert production free trial to what it was bfeore for
 *   production"*, and on the split: *"the free trial for v2 is the 5 post
 *   thing, for the production right now its should still be the 7 day thing"*.
 *   So `main` is a seven-day clock again, `lib/trial-gate.ts` compares
 *   `trialEndsAt` to `now` again, and `lib/__tests__/trial-is-five-posts.test.ts`
 *   is gone along with the rule it pinned. This module SURVIVED the revert on
 *   purpose: the revert is about the RULE, not about undoing the structure that
 *   stops the copy contradicting the gate. Every surface still imports from
 *   here, and `app/__tests__/trial-copy.test.ts` still fails if one drifts out.
 *
 * ═══ ⚠️ HAZARD: A `v2/catchup` → `main` MERGE WILL SILENTLY UNDO THIS ══════
 * `a83aec3d4` is an ANCESTOR of `v2/catchup`, and `v2/catchup` deliberately
 * KEEPS the five-post trial. Git will therefore most likely take V2's side on
 * every file below when those branches merge, quietly restoring the five-post
 * rule on production with no conflict to review.
 *
 * This is written down, not solved — naming it is the deliverable. Whoever
 * performs that merge must decide the trial rule EXPLICITLY, file by file:
 *   lib/trial-gate.ts, lib/stripe.ts, lib/plan.ts, lib/notifications.ts,
 *   lib/help/system-prompt.ts, components/layout/{Sidebar,TrialGate}.tsx,
 *   app/page.tsx, app/pricing/page.tsx, app/pricing/decide/page.tsx,
 *   app/trial-copy.ts, worker/index.ts.
 *
 * ═══ THE PROPERTY THAT KEEPS THE COPY HONEST ═══════════════════════════════
 * Every trial-copy surface IMPORTS from here instead of retyping the number,
 * and the number itself comes from `TRIAL_DAYS` in `lib/trial-gate.ts` — the
 * same constant `lib/stripe.ts` derives `TRIAL_DURATION_MS` from and the gate
 * enforces. The pages cannot promise a different trial than the code gives.
 */
import { TRIAL_DAYS } from "@/lib/trial-gate";

export { TRIAL_DAYS };

/** The short label, e.g. "7-day free trial". For buttons, badges and bullet rows. */
export const TRIAL_SHORT_LABEL = `${TRIAL_DAYS}-day free trial`;

/** The one honest sentence. It states the ONLY bound there is. */
export const TRIAL_LIMIT_SENTENCE = `Your trial ends ${TRIAL_DAYS} days after you sign up.`;

/** What the trial includes, for a pricing bullet. */
export const TRIAL_INCLUDES_SENTENCE = `${TRIAL_DAYS} days of full Max access, no card required.`;

/** Shown once the clock has run out — the /pricing/decide headline. */
export const TRIAL_ENDED_HEADLINE = `Your ${TRIAL_DAYS}-day free trial has ended`;

/** Whole days left on the clock. Clamped, so a lapsed trial never renders a negative. */
export function trialDaysRemaining(daysLeft: number): number {
  return Math.max(0, Math.min(TRIAL_DAYS, daysLeft));
}

/** The countdown every in-app surface renders. */
export function trialRemainingSentence(daysLeft: number): string {
  const left = trialDaysRemaining(daysLeft);
  if (left === 0) return "Your free trial has ended.";
  return `${left} day${left === 1 ? "" : "s"} left in your free trial`;
}
