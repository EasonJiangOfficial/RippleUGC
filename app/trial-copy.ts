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
 * psots"*. The fix then was to DELETE the clock, not to reword the promise.
 *
 * The property that stops this drifting again: every trial-copy surface IMPORTS
 * from here instead of retyping the number, and `app/__tests__/trial-copy.test.ts`
 * fails if a page hardcodes one.
 *
 * ═══ ⚠️ THE RULE MOVED TWICE ON 2026-08-31. READ BOTH. ════════════════════
 * 1. SUPERSEDED (2026-08-15): *"for trial contradctions fix them it should be
 *    5 free psots"* — five posts, no clock.
 * 2. SUPERSEDED (2026-08-31, earlier): *"When I said there was no clock, I
 *    didn't think about the system enough back then. Override that and
 *    implement the seven-day trial thing again"* — the clock returned and both
 *    bounds stood, so this file said "whichever comes first".
 * 3. CURRENT (2026-08-31, later): *"shorten this to trial ends in 7 days, also
 *    what do you mean whichever one comes first, it should be 7 days, theres
 *    no 5 posts and the trial is over, the person can use normal api posting,
 *    they have enough credits for 5 boosted posts"*.
 *
 * So the sentences below name DAYS and nothing else. `TRIAL_FREE_POSTS` is
 * still imported, because five is still the SIZE of the credit grant — but no
 * sentence here may present it as an ending. See lib/trial-gate.ts.
 */
import { TRIAL_DURATION_MS, TRIAL_FREE_POSTS } from "@/lib/trial-gate";

/** One day, in ms. Local so the day helpers below read as arithmetic. */
const DAY_MS = 24 * 60 * 60 * 1000;

export { TRIAL_FREE_POSTS };

/**
 * ═══ THE DAY BOUND, FOR EVERY SURFACE THAT SHOWS IT ═══════════════════════
 *
 * Owner, 2026-08-31, overriding his own 2026-08-15 ruling: *"When I said there
 * was no clock, I didn't think about the system enough back then. Override
 * that and implement the seven-day trial thing again"*, and on the sidebar
 * widget: *"it should show the bar counting down seven days as well"*.
 *
 * ⚠️ THE TOTAL IS DERIVED FROM `TRIAL_DURATION_MS`, NEVER TYPED. That constant
 * is what actually stamps `trialEndsAt` (lib/stripe.ts, lib/auth.ts,
 * lib/plan/creator-trial-grant.ts). A literal 7 here would keep rendering 7
 * after somebody changed the trial to 14, which is the exact class of bug
 * this whole module exists to prevent.
 */
export const TRIAL_TOTAL_DAYS = Math.round(TRIAL_DURATION_MS / DAY_MS);

/**
 * ═══ WHERE A TRIAL CREATOR GOES TO UPGRADE ════════════════════════════════
 *
 * Owner, 2026-08-31, verbatim: *"For the trial period allow them to top up if
 * they decide to choose an upgraded plan. Obviously put them through the type
 * form if they haven't done it. If they have then just show the plan cards and
 * how much it costs compared to how much they'll make, depending on the
 * information they put in the form"*.
 *
 * ONE href, so the server refusal (`POST /api/credits/topup`) and the client
 * that renders it can never point at two different screens.
 *
 * ⚠️ THE TYPEFORM-OR-CARDS BRANCH IS DECIDED AT THE DESTINATION, NOT BY THE
 * CALLER. `/pricing/decide` is the only place that knows whether this creator
 * has answers on file. A caller that tried to pick would be a second copy of
 * that rule, and the two would drift.
 *
 * ⚠️ IT LIVES HERE, NOT IN THE ROUTE. A `route.ts` may only export the HTTP
 * verbs Next permits (see app/__tests__/page-module-export-surface.test.ts);
 * exporting a constant from one turns `tsc --noEmit` red as soon as a dev
 * server compiles the route.
 */
export const TRIAL_UPGRADE_HREF = "/pricing/decide";

/** The short label, e.g. "7-day free trial". For buttons, badges, bullet rows.
 *  ⚠️ DAYS, NOT POSTS, SINCE 2026-08-31 — it used to read "5 free posts", which
 *  named a bound the trial no longer has. */
export const TRIAL_SHORT_LABEL = `${TRIAL_TOTAL_DAYS}-day free trial`;

/**
 * The one honest sentence. It names the ONE ending the code performs.
 *
 * ⚠️ REWRITTEN TWICE ON 2026-08-31. It read *"Your trial ends after 5 posted
 * videos. There is no time limit."* (written 2026-08-15, clock deleted), then
 * *"Your trial ends at whichever comes first: 5 published videos, or 7 days."*
 * (written hours ago, when the clock came back beside the post budget). The
 * owner read that second version on /pricing and struck the post half:
 * *"shorten this to trial ends in 7 days ... theres no 5 posts and the trial
 * is over, the person can use normal api posting"*.
 *
 * ⛔ THE NUMBER IS INTERPOLATED, NEVER TYPED. It comes from `TRIAL_DURATION_MS`
 * via {@link TRIAL_TOTAL_DAYS}: this module exists because five surfaces each
 * hand-typed the trial's size and three of them were wrong.
 */
export const TRIAL_LIMIT_SENTENCE = `Your trial ends after ${TRIAL_TOTAL_DAYS} days.`;

/** What the trial includes, for a pricing bullet.
 *  ⚠️ It used to open with "5 free posts", which read as a posting allowance.
 *  Posting through the API is free on every plan, so there is no allowance to
 *  name — the trial gives full Max access for the week and nothing is capped. */
export const TRIAL_INCLUDES_SENTENCE = `Full Max access, no card required.`;

/** Shown once the clock runs out — the /pricing/decide headline.
 *  ⚠️ It read "You have posted all 5 of your free videos" until 2026-08-31.
 *  Publishing ends nothing now, so that headline was untrue for every cohort
 *  that reached this screen. */
export const TRIAL_ENDED_HEADLINE = `Your ${TRIAL_TOTAL_DAYS} day free trial has ended`;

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

/**
 * Whole days left in the trial, rounded UP so the last partial day still reads
 * as a day, and CLAMPED AT ZERO.
 *
 * ⚠️ THE CLAMP IS THE POINT. An expired trial must read as expired, never as
 * "-2 days left" — and `trialEndsAt` sits in the past for every account that
 * has already been walled, which is a large cohort, not an edge case.
 *
 * ⚠️ `now` IS A PARAMETER, SO THE CALLER OWNS FRESHNESS. A day count computed
 * once (at mount, or on the server and cached) is wrong within the hour. The
 * sidebar re-evaluates this on a timer; see components/layout/Sidebar.tsx.
 */
export function trialDaysLeft(
  trialEndsAt: Date | string | null | undefined,
  now: Date = new Date(),
): number {
  if (!trialEndsAt) return 0;
  const ends = typeof trialEndsAt === "string" ? new Date(trialEndsAt) : trialEndsAt;
  if (Number.isNaN(ends.getTime())) return 0;
  return Math.max(0, Math.ceil((ends.getTime() - now.getTime()) / DAY_MS));
}

/** "3 days left", "1 day left", "Trial ended". Never a negative. */
export function trialDaysSentence(daysLeft: number): string {
  if (daysLeft <= 0) return "Trial ended";
  return `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}

/**
 * ═══ HOW FULL THE TRIAL BAR IS — THE COPY SIDE OF `isTrialOver` ═══════════
 *
 * The trial ends on the clock and on nothing else ({@link isTrialOver},
 * lib/trial-gate.ts), so the bar draws the days and only the days.
 *
 * Returns the FRACTION REMAINING: 1 = untouched, 0 = over. Clamped at both
 * ends, so an expired trial reads empty rather than negative.
 *
 * ⚠️ IT REPLACED `trialClosestBound`, which took the `min` of the days
 * remaining and the posts remaining and named which one it drew. With the post
 * bound gone that `min` could only ever pick the days, and its `bound` field
 * had one possible value — a two-bound widget with one bound left.
 */
export function trialProgressFraction(daysLeft: number): number {
  if (TRIAL_TOTAL_DAYS <= 0) return 0;
  return Math.max(0, Math.min(1, daysLeft / TRIAL_TOTAL_DAYS));
}

/**
 * ═══ THE SAME TRIAL, BEFORE THE CLOCK RUNS OUT ════════════════════════════
 *
 * {@link TRIAL_ENDED_HEADLINE} is only ever true AFTER the trial is over, and
 * /pricing/decide rendered it for the WHOLE trial cohort — including a creator
 * with seven days still to run, who is linked here from the sidebar and can
 * simply type the URL. They were told their trial had ended and invited to
 * pay, which is the sentence most likely to make somebody stop using access
 * they still hold.
 *
 * The community cohort already had this fixed, and only the community cohort:
 * `communityFundingEndsAt` switches that half of the page to the future tense
 * and names the date (see {@link communityFundingEndingHeadline}). These are
 * its trial twins, so one page has one rule.
 *
 * ⚠️ THE DATE IS A PARAMETER, like every other date in this file. It is the
 * account's own `trial.trialEndsAt` off GET /api/user/plan, not a constant —
 * every trial ends on a different day.
 *
 * ⛔ THE TENSE IS THE SERVER'S CALL, NOT A CLIENT CLOCK COMPARISON. The caller
 * picks between these and the `_ENDED_` pair on `trial.trialExpired`, which is
 * `isTrialOver` (lib/trial-gate.ts) — the same single authority the wall
 * itself uses, so the headline and the gate can never disagree.
 */
export function trialEndsOnLabel(endsAt: Date): string {
  // The account's own instant, so it is rendered in the reader's zone —
  // unlike COMMUNITY_FUNDING_ENDS_AT, which is a fixed 00:00Z cutoff shared by
  // every member of that cohort and therefore pinned to UTC.
  return endsAt.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/** The live-trial headline. Names the date, so it cannot read as "someday". */
export function trialEndingHeadline(endsAt: Date): string {
  return `Your ${TRIAL_TOTAL_DAYS} day free trial ends on ${trialEndsOnLabel(endsAt)}`;
}

/**
 * The live-trial body. Same three facts the ended copy carries (where they
 * are, what the choice is, that nothing is charged yet) with the one addition
 * that only makes sense before the fact: choosing now costs no interruption.
 * The choice is Max, Pro or Lite: Lite is a sold plan again (owner,
 * 2026-10-23).
 */
export function trialEndingBody(endsAt: Date): string {
  return `You are on Max for the rest of your trial, until ${trialEndsOnLabel(
    endsAt,
  )}. Pick a plan before then and you keep posting without a break: keep Max, step down to Pro, or step down to Lite.`;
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

/**
 * ═══ THE SAME COHORT, BEFORE THE FUNDING ACTUALLY STOPS ════════════════════
 *
 * {@link COMMUNITY_FUNDING_ENDED_HEADLINE} above is only ever true AFTER the
 * cutoff, which meant the Creator Catalyst cohort got no notice whatsoever
 * until the moment they were already locked out. Owner: *"If they renew before
 * the 15th they should get the warning before the 15th"*, and *"And the
 * screen"*.
 *
 * That sequence was about to be worse than merely silent. Seven of these
 * subscriptions renew between Sept 7 and Sept 14, every one of them at $0.00
 * because of the 100% coupon, so those seven would have received a RENEWAL
 * RECEIPT reading "you are subscribed and fine" and then lost access days
 * later. The advance warning exists to make that impossible.
 *
 * ⚠️ THE DATE IS A PARAMETER, NEVER A LITERAL. The owner has not settled
 * between Sept 15 and Sept 16 UTC, so every one of these functions takes the
 * date and `COMMUNITY_FUNDING_ENDS_AT` (lib/plan-expiry.ts) is the only place
 * it is written down. Moving that constant moves this copy, with nothing else
 * to remember.
 *
 * ⚠️ FUTURE TENSE, unlike the `_ENDED_` pair. "has ended" said to somebody who
 * can still post today is simply false, and it is the sentence that would make
 * a creator stop using an account they have paid-for access to for another
 * week.
 *
 * Deleted with COMMUNITY_FUNDED_BRAND_ID, same as the ended pair.
 */
export function communityFundingEndsOnLabel(endsAt: Date): string {
  // UTC, because the constant is an instant at 00:00Z: rendered in a local
  // zone behind UTC it would name the 14th to a creator in California and the
  // 15th to one in Berlin, from the same source of truth.
  return endsAt.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** The warning headline. Names the date, so it can never be read as "someday". */
export function communityFundingEndingHeadline(endsAt: Date): string {
  return `Creator Catalyst stops covering your Ripple plan on ${communityFundingEndsOnLabel(
    endsAt,
  )}`;
}

/**
 * The warning body. Carries the same three facts the ended copy does (what is
 * happening, that their work is safe, what to do) with the one addition that
 * only makes sense before the fact: acting now costs them no interruption.
 */
export function communityFundingEndingBody(endsAt: Date): string {
  return `Your Creator Catalyst membership is paying for this plan, and that funding ends on ${communityFundingEndsOnLabel(
    endsAt,
  )}. Everything you have made is safe and stays in your account. Pick a plan before then and you keep posting without a break.`;
}

/**
 * Whole days between now and the cutoff, rounded UP so the last partial day
 * still counts as a day, and clamped at 0 so a clock skew past the cutoff can
 * never render a negative.
 */
export function communityFundingDaysLeft(
  endsAt: Date,
  now: Date = new Date(),
): number {
  const ms = endsAt.getTime() - now.getTime();
  return Math.max(0, Math.ceil(ms / 86_400_000));
}

/**
 * ═══ WHAT A LIVE SUBSCRIBER'S MONEY DOES WHEN THEY STEP DOWN ══════════════
 *
 * Added 2026-08-31, with the fix that lets a live subscriber pick a plan on
 * /pricing/decide at all (lib/stripe/live-plan-change.ts). That change moves
 * them onto the new price IN PLACE with `proration_behavior:
 * "create_prorations"`, and Stripe does not refund a negative proration — it
 * lands on the customer's credit balance and eats their next invoices.
 *
 * The owner accepted that outcome (*"On the downgrade credit thing, yeah
 * that's fine"*), which makes it a thing the buyer must be TOLD rather than
 * left to discover on a card statement that never gets smaller.
 *
 * ⛔ IT NEVER SAYS "REFUND". There is no refund path and there must not be one.
 */
export const EXISTING_SUBSCRIBER_CREDIT_NOTE =
  "You are already subscribed. Moving to a smaller plan takes effect straight away, and the unused part of what you already paid becomes credit against your next invoices. It is not refunded to your card.";

/**
 * ═══ THE PRE-V2 LOYALTY DISCOUNT'S WORDS ══════════════════════════════════
 * Owner, 2026-09-01: *"for the pre v2 loyalty yeah make sure 30% first month
 * shows up on the decision screen for them"*. So it is stated on the screen
 * where the choice is made, not discovered on a receipt.
 *
 * ⚠️ THE PERCENTAGE IS A PARAMETER, NEVER A TYPED NUMBER. It comes from
 * `V2_LOYALTY_PERCENT_OFF` (lib/billing/v2-loyalty.ts), the same constant that
 * decides what Stripe is actually sent — this file exists because five
 * hand-typed trial claims once disagreed with the code, and a hand-typed "30%"
 * here would be the sixth.
 *
 * ⚠️ THESE STRINGS ARE ENGLISH-ONLY, LIKE THE REST OF THIS FILE AND THE REST
 * OF /pricing/decide. The i18n catalogue (lib/i18n) covers the EDITOR surface
 * and the landing page; the decide screen has no locale hook and every other
 * sentence on it — headline, cohort copy, EXISTING_SUBSCRIBER_CREDIT_NOTE —
 * lives here as a plain constant. Translating one banner on an otherwise
 * untranslated paywall would be inconsistent, not localised.
 */
export const V2_LOYALTY_EYEBROW = "You were here before V2";

/** The banner body. `percentOff` comes from V2_LOYALTY_PERCENT_OFF. */
export function v2LoyaltyBody(percentOff: number): string {
  return (
    `Thanks for being with Ripple before V2. Your first month is ${percentOff}% off ` +
    `on whichever plan you pick below, applied automatically at checkout on monthly ` +
    `billing. Month two onwards is the normal price shown on the card. If you are ` +
    `already subscribed and moving to a smaller plan, your credit is used first, so ` +
    `the discount can only ever make that first month cheaper, never dearer.`
  );
}

/** The per-card line: "First month $69.30, then $99/mo." */
export function v2LoyaltyFirstMonthNote(
  discountedPrice: string,
  fullPrice: string,
): string {
  return `First month $${discountedPrice}, then $${fullPrice}/mo`;
}
