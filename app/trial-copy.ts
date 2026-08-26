/**
 * THE TRIAL'S USER-FACING WORDS — ONE SOURCE, SO THEY CANNOT DISAGREE AGAIN.
 *
 * ═══ WHY THIS EXISTS (owner ruling, 2026-08-15) ════════════════════════════
 * `app/page.tsx` said *"Not a countdown"* in one section and *"7-day free
 * trial"* in four others. `app/pricing/page.tsx` said *"Start free on Max for 7
 * days"*. `app/pricing/decide/page.tsx` said *"Your 7-day free trial has
 * ended"*. The support bot (`lib/help/system-prompt.ts`) told users they get
 * *"7 days of full Max access"*. And `lib/trial-gate.ts` actually cut people
 * off on day 7. Five hand-typed claims, and the code enforced a sixth thing.
 *
 * Owner, verbatim: *"for trial contradctions fix them it should be 5 free
 * psots"*. The fix was to DELETE the clock, not to reword the promise — so
 * "Not a countdown" is now simply true.
 *
 * The property that stops this drifting again: every trial-copy surface IMPORTS
 * from here instead of retyping the number, and `app/__tests__/trial-copy.test.ts`
 * fails if a page hardcodes one or reintroduces a day count.
 *
 * ⚠️ `lib/stripe.ts`'s `TRIAL_DURATION_MS` still exists and still sets
 * `trialEndsAt` at registration. That column is now only the MARKER that an
 * account HAS a trial — it is not an expiry and nothing compares it to `now`.
 * So there is deliberately nothing here to keep in sync with it, and no day
 * number for any page to render.
 */
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

export { TRIAL_FREE_POSTS };

/** The short label, e.g. "5 free posts". For buttons, badges and bullet rows. */
export const TRIAL_SHORT_LABEL = `${TRIAL_FREE_POSTS} free posts`;

/**
 * The one honest sentence. It states the ONLY bound there is, and says out loud
 * that there is no other — a creator who reads "5 free videos" will otherwise
 * assume a clock, because every other free trial they have ever used had one.
 */
export const TRIAL_LIMIT_SENTENCE = `Your trial ends after ${TRIAL_FREE_POSTS} posted videos. There is no time limit.`;

/** What the trial includes, for a pricing bullet. */
export const TRIAL_INCLUDES_SENTENCE = `${TRIAL_FREE_POSTS} free posts with full Max access, no card required.`;

/** Shown once the budget is spent — the /pricing/decide headline. */
export const TRIAL_ENDED_HEADLINE = `You have posted all ${TRIAL_FREE_POSTS} of your free videos`;

/** How many of the free videos are left. Clamped, so a racing double-post
 *  can never render a negative. */
export function trialPostsRemaining(used: number): number {
  return Math.max(0, TRIAL_FREE_POSTS - used);
}

/** The counter every in-app surface renders INSTEAD of a countdown. */
export function trialRemainingSentence(used: number): string {
  const left = trialPostsRemaining(used);
  if (left === 0) return `You have posted all ${TRIAL_FREE_POSTS} of your free videos.`;
  return `${left} of your ${TRIAL_FREE_POSTS} free videos left`;
}
