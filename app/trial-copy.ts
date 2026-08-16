/**
 * Single source for the trial's ONE number, so the landing page, /pricing, and
 * `lib/trial-gate.ts` — the module that actually ENFORCES the trial — can never
 * say different things about when it ends.
 *
 * ═══ WHY THIS EXISTS (2026-08-15) ═══════════════════════════════════════════
 * `app/page.tsx` said *"Not a countdown"*. `app/pricing/page.tsx` said
 * *"7-day free trial"*. `lib/trial-gate.ts` cut people off on day 7. Three
 * hand-typed claims, three different facts.
 *
 * ═══ THE RULING: FIVE POSTED VIDEOS, NO CLOCK ══════════════════════════════
 * Owner, 2026-08-15, verbatim: *"for trial contradctions fix them it should be
 * 5 free psots"*. The fix was to DELETE the clock, not to reword the promise:
 * `needsTrialDecision` and `isTrialFunded` now both end on the post budget and
 * nothing else, so "not a countdown" is simply true. `TRIAL_DAYS` — and the
 * whole "or 7 days, whichever comes first" half of the sentence — is GONE.
 *
 * ⚠️ `lib/stripe.ts`'s `TRIAL_DURATION_MS` still exists and still sets
 * `trialEndsAt` at registration. That column is now only the MARKER that an
 * account HAS a trial (a team-provisioned seat never gets one) — it is not an
 * expiry and nothing compares it to `now`. So there is deliberately nothing
 * here to keep in sync with it, and no day number for a page to render.
 *
 * The property that stops this drifting again is unchanged: every trial-copy
 * surface IMPORTS from here instead of retyping the number, and
 * `app/__tests__/trial-copy.test.ts` fails if a page hardcodes one.
 */
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

export { TRIAL_FREE_POSTS };

/**
 * The one honest sentence. States the ONLY bound there is, and says out loud
 * that there is no other — a creator who reads "5 free videos" will otherwise
 * assume a clock, because every other free trial they have ever used had one.
 */
export const TRIAL_LIMIT_SENTENCE = `Your trial ends after ${TRIAL_FREE_POSTS} posted videos — there is no time limit.`;

/**
 * The remaining-posts counter every in-app surface renders instead of a
 * countdown. `used` is the live count of settled posts
 * (`countTrialPostsPublished`, lib/trial-posts.ts); it is clamped so a racing
 * double-post can never render a negative.
 *
 * "2 of your 5 free videos left" — the shape the owner asked for.
 */
export function trialPostsRemaining(used: number): number {
  return Math.max(0, TRIAL_FREE_POSTS - used);
}

export function trialRemainingSentence(used: number): string {
  const left = trialPostsRemaining(used);
  if (left === 0) return `You have posted all ${TRIAL_FREE_POSTS} of your free videos.`;
  return `${left} of your ${TRIAL_FREE_POSTS} free videos left`;
}
