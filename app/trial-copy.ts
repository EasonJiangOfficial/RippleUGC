/**
 * Single source for the trial's two numbers, so the landing page, /pricing,
 * and `lib/trial-gate.ts` — the module that actually ENFORCES the trial —
 * can never say three different things about when it ends.
 *
 * ═══ WHY THIS EXISTS (2026-08-15) ═══════════════════════════════════════════
 * `app/page.tsx` said *"Not a countdown"*. `app/pricing/page.tsx` said
 * *"7-day free trial"*. `lib/trial-gate.ts`'s `needsTrialDecision` actually
 * fires on `trialPostsPublished >= TRIAL_FREE_POSTS` **OR** `trialEndsAt <=
 * now` — whichever comes first. Three hand-typed claims, three different
 * facts, and the landing page was flatly false: there IS a clock.
 *
 * The fix is not to change enforcement — both limits stay, per owner ruling —
 * it is to make it impossible for a page to hardcode a number that disagrees
 * with the constant that actually enforces it. Every trial-copy surface
 * imports from here instead of retyping "5" or "7".
 */
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

export { TRIAL_FREE_POSTS };

/**
 * The trial's day bound.
 *
 * ⚠️ NOT IMPORTED from `lib/stripe.ts`'s `TRIAL_DURATION_MS` — the constant
 * that actually sets `trialEndsAt` — because this module is pulled into
 * "use client" pages (`app/page.tsx`), and `lib/stripe.ts` imports the
 * `stripe` SDK at module scope. That's real weight to ship to every landing-
 * page visitor for one integer, and `lib/stripe.ts` is outside this change's
 * owned paths to split apart the way `lib/storage-url.ts` was split from
 * `lib/storage.ts` for the same reason.
 *
 * Kept honest instead by `app/__tests__/trial-copy.test.ts`, which imports
 * `TRIAL_DURATION_MS` SERVER-SIDE (tests run in Node, never in a browser
 * bundle) and fails the moment this number and that constant disagree — so a
 * change to the real trial length still can't leave this one stale, it just
 * fails the gate instead of silently drifting.
 */
export const TRIAL_DAYS = 7;

/**
 * The one honest sentence: the trial ends at whichever bound is hit first.
 * Mirrors the order `needsTrialDecision` checks them in (posts before date).
 */
export const TRIAL_LIMIT_SENTENCE = `Your trial ends after ${TRIAL_FREE_POSTS} posted videos or ${TRIAL_DAYS} days — whichever comes first.`;
