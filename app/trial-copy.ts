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

/**
 * The OTHER reason a creator lands on /pricing/decide, and the reason this
 * constant had to exist (production audit, 2026-08-26).
 *
 * `needsDecision` in lib/plan.ts is an OR: a spent trial, **or**
 * `needsFreePlanUpgrade` — a stored `FREE` plan, which the owner retired
 * (2026-08-11, "there will no longer be a free plan"). The decide page rendered
 * {@link TRIAL_ENDED_HEADLINE} unconditionally, so the second cohort was told it
 * had posted five free videos. On production 23 accounts store `FREE`; **five of
 * them have `trialEndsAt: null`** — they never had a trial and never posted a
 * free video, and that sentence was simply untrue to their face on the one
 * screen they have to pay from.
 *
 * `trial.trialEndsAt` (already on the GET /api/user/plan payload) is the marker
 * that separates them: non-null means this account HAS a trial, so the trial
 * headline is the honest one; null means the free plan is all they ever had.
 */
export const FREE_PLAN_RETIRED_HEADLINE = "Ripple no longer has a free plan";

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

/**
 * ═══ THE THIRD REASON A CREATOR LANDS ON /pricing/decide ═══════════════════
 *
 * Creator Catalyst, a community that was PAYING for its members' Ripple
 * subscriptions, ended its partnership. Owner, verbatim: *"they shuoldnt get
 * charged for the next month it goes to a screen where they decide to stay and
 * then pay or just not pay and not use ripple for Creator Catalyst"*.
 *
 * Neither existing headline is true for them. {@link TRIAL_ENDED_HEADLINE}
 * tells 23 accounts that hold a trial marker they posted five free videos, when
 * what actually happened is that somebody else stopped paying their bill.
 * {@link FREE_PLAN_RETIRED_HEADLINE} tells the rest their free plan was retired,
 * and they were never on a free plan at all: they were on MAX, comped.
 *
 * The separator is `communityFunded` on the GET /api/user/plan payload, which
 * is true only for a member of the Creator Catalyst brand whose access has
 * expired (lib/plan-expiry.ts). It is deleted with that constant.
 */
export const COMMUNITY_FUNDING_ENDED_HEADLINE =
  "Creator Catalyst is no longer covering your Ripple plan";

/**
 * The body, replacing the trial/free-plan sentence for this cohort. It has to
 * carry three facts and nothing else: what actually happened, that their work
 * is safe, and the two real choices the owner named.
 *
 * ⚠️ NO DATE IS NAMED HERE ON PURPOSE. This sentence is only ever rendered
 * AFTER the access has already ended, so a date would be describing the past
 * and would go stale the moment the cutoff moves. The date lives in exactly one
 * place, `COMMUNITY_FUNDING_ENDS_AT` (lib/plan-expiry.ts), which is what the
 * wind-down script writes.
 */
export const COMMUNITY_FUNDING_ENDED_BODY =
  "Your Creator Catalyst membership was paying for this plan, and that funding has ended. Everything you have made is safe and stays in your account. Pick a plan below to keep posting, or do nothing and your access stops here.";
