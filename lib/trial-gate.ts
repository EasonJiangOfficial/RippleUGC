import { creatorRolloutTrialEndsAt, isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
import { isExplicitPlanGrant } from "@/lib/plan/grant-markers";
/**
 * THE TRIAL RULE — ONE AUTHORITY, ONE BOUND: THE CLOCK.
 *
 * ═══ THE CURRENT RULING (owner, 2026-08-31, third revision that day) ═══════
 * Verbatim: *"shorten this to trial ends in 7 days, also what do you mean
 * whichever one comes first, it should be 7 days, theres no 5 posts and the
 * trial is over, the person can use normal api posting, they have enough
 * credits for 5 boosted posts"*.
 *
 * So the trial ends on the clock ALONE:
 *   · SEVEN DAYS — `trialEndsAt <= now` (stamped `now + TRIAL_DURATION_MS`
 *     on explicit Decide acceptance or operator trial restoration).
 * ONE predicate says so, {@link isTrialOver}, and every other function in this
 * module and every caller outside it derives from that one — so the rule can
 * never be spelled two ways in two places. That property is why narrowing the
 * rule for the third time was a one-line change here instead of an audit of
 * thirty call sites; keep it.
 *
 * ⛔ FIVE POSTS ENDS NOTHING. {@link TRIAL_FREE_POSTS} survives, and it is a
 * DESCRIPTION, not a bound: 27.5 credits (`TRIAL_CREDIT_GRANT`,
 * lib/credits/plans.ts) is what five videos edited and posted on the boosted
 * rail costs. Posting through the API is free on every plan, so publishing can
 * never end a trial and nothing may refuse a post because five have gone out.
 * A creator who publishes fifty inside the week is still trialing on day six.
 *
 * ═══ SUPERSEDED RULING #1 (owner, 2026-08-15) ══════════════════════════════
 * Verbatim: *"for trial contradctions fix them it should be 5 free psots"*.
 * That ruling DELETED the clock and made five posts the only bound; this
 * module was written around the clock's absence ("THERE IS NO CLOCK. DO NOT
 * ADD ONE BACK."). Superseded by the same person, below.
 *
 * ═══ SUPERSEDED RULING #2 (owner, 2026-08-31, earlier the same day) ════════
 * Verbatim: *"When I said there was no clock, I didn't think about the system
 * enough back then. Override that and implement the seven-day trial thing
 * again"*. That put the clock back and left the post budget standing, so
 * `isTrialOver` was a DISJUNCTION — "seven days or five videos, whichever
 * comes first" — for a few hours (commit 73c65aee8, ~55 assertions across ~17
 * files rewritten to pin it). The owner then read that sentence on the pricing
 * page and rejected the post half outright (quoted at the top).
 *
 * ⚠️ READ BOTH SUPERSESSIONS BEFORE CHANGING THIS AGAIN. The rule moved twice
 * on 2026-08-31. What survived every revision is the reason the module exists:
 * the copy and the code must name the SAME ending. The 08-15 damage was that
 * they did not.
 *
 * When the seven days are up the user is NOT charged. The next plan-status
 * read persists FREE for an unpaid MAX trial, and the app blocks them at
 * /pricing/decide until a paid choice is verified:
 *   - Downgrade to Free  → plan = FREE,  trialDecisionMade = true
 *   - Continue with paid → Stripe checkout → plan = PRO/MAX, trialDecisionMade = true
 *
 * ═══ WHAT `trialEndsAt` IS ═════════════════════════════════════════════════
 * BOTH a marker AND an expiry, and the two readings are not in tension:
 *   · `trialEndsAt !== null` means "this account HAS a trial". A
 *     team-provisioned seat (lib/team/provision.ts) never gets one, and a
 *     cancelled ex-customer has it NULLed by the Stripe webhook. Every
 *     `!trialEndsAt` short-circuit in this file is that reading, and it still
 *     has to come FIRST: an account with no trial has no clock to expire.
 *   · once the marker is present, `trialEndsAt <= now` ends the trial — the
 *     seven days the owner promised, and since 2026-08-31 the ONLY thing that
 *     ends it. `lib/stripe.ts`'s `TRIAL_DURATION_MS` (7 days) stamps it.
 * ⚠️ Read it through {@link isTrialOver}. A bare `<= now` at a call site is a
 * second copy of the rule, and the rule has already moved three times.
 *
 * Pure module — no Prisma, no next/*, no next-auth — so the Railway worker and
 * the Next app can both import it.
 */
import type { PostStatus } from "@prisma/client";

/**
 * ═══ ⛔ NOT A BOUND. WHAT THE TRIAL'S CREDIT GRANT BUYS. ═══════════════════
 *
 * Owner, 2026-08-31: *"theres no 5 posts and the trial is over, the person can
 * use normal api posting, they have enough credits for 5 boosted posts"*.
 *
 * So five is a SIZE, not a LIMIT. `TRIAL_CREDIT_GRANT` (27.5 credits,
 * lib/credits/plans.ts) is sized to exactly five videos edited and posted
 * across three platforms each on the BOOSTED rail. Normal API posting is free
 * on every plan, so a trialing creator can publish as many videos as they like
 * and the trial still runs for its seven days.
 *
 * WHAT MAY STILL READ IT:
 *   · copy that describes the grant ("enough for 5 videos edited and posted"),
 *   · the informational counters — the admin roster's "N posts left"
 *     (app/api/admin/route.ts) and the worker's trial nudge — both of which
 *     merely REPORT. ⚠️ `trial.postsUsed` on GET /api/user/plan was on this
 *     list until 2026-08-31 and is DELETED: it had no reader left once the
 *     sidebar rail became a day countdown, and the query behind it ran on
 *     every plan fetch,
 *   · {@link TRIAL_POSTS_SELECT}'s `take`, an O(5) read cap for those counters.
 *
 * ⛔ WHAT MAY NOT: {@link isTrialOver}, or any gate that refuses a post. The
 * trial ends on the clock and on nothing else.
 */
export const TRIAL_FREE_POSTS = 5;

/**
 * ═══ THE TRIAL'S OTHER NUMBER: HOW LONG IT RUNS ═══════════════════════════
 *
 * Seven days, in milliseconds. It is what every writer of `trialEndsAt` stamps
 * (explicit Decide acceptance or operator restoration, never signup) and what {@link isTrialOver} compares
 * against.
 *
 * ⚠️ DEFINED IN `lib/trial-duration.ts` AND RE-EXPORTED HERE. It used to sit
 * beside the Stripe client, and `lib/stripe.ts` constructs the Stripe SDK — so
 * any CLIENT component that wanted to render "3 days left" had to pull the
 * whole SDK into the browser bundle to learn the number 7. Moving it into THIS
 * module then created an import cycle on lib/stripe.ts, so it lives in a leaf
 * that imports nothing; read that file for the full reason. `lib/stripe.ts`
 * re-exports it too, so every existing importer is unchanged.
 *
 * ⚠️ AND IT IS A DEADLINE AGAIN. Owner, 2026-08-31, overriding his own
 * 2026-08-15 ruling: *"When I said there was no clock, I didn't think about
 * the system enough back then. Override that and implement the seven-day trial
 * thing again"*. Between those two dates this value was inert — a marker's
 * arbitrary offset. Changing it now changes when trials end.
 */
export { TRIAL_DURATION_MS } from "@/lib/trial-duration";

/**
 * The `ScheduledPost.status` values that mean "this video GENUINELY WENT OUT".
 *
 * A trial slot is spent by publication, never by intent. Each exclusion is a
 * real case that would otherwise charge a creator for something they did not
 * get:
 *
 *   PENDING_APPROVAL     drafted, nothing left Ripple.        NOT COUNTED
 *   SCHEDULED            queued, may never run.               NOT COUNTED
 *   PUBLISHING           in flight, outcome unknown — counting
 *                        it burns a slot that may FAIL a
 *                        second later.                        NOT COUNTED
 *   FAILED               we tried and every target failed.
 *                        Charging a trial slot for OUR failure
 *                        is the worst outcome available here.  NOT COUNTED
 *   CANCELLED            withdrawn before it ran.             NOT COUNTED
 *   REJECTED             refused at review.                   NOT COUNTED
 *   PUBLISHED            every target live.                   COUNTED
 *   PARTIALLY_PUBLISHED  at least one target live — the video
 *                        IS on the internet in front of a real
 *                        audience. See below.                 COUNTED
 *
 * ⚠️ WHY `PARTIALLY_PUBLISHED` COUNTS. The creator received the thing the trial
 * promises. Not counting it would let an account take five successful
 * single-platform publishes for free and still hold five untouched slots,
 * purely because a sixth target 401'd. It is also the definition Ripple already
 * uses everywhere money is at stake — `lib/pay-cycle-service.ts` selects this
 * exact pair for the same question ("did this post go out?"), and the trial
 * meter disagreeing with the pay cycle about what a delivered post is would be
 * its own bug. The failed targets stay separately retryable, and a successful
 * retry flips the SAME row to PUBLISHED rather than creating a second post.
 *
 * Typed `readonly PostStatus[]` so renaming or deleting a status in
 * schema.prisma is a compile error here, not a silently empty filter.
 */
export const TRIAL_COUNTED_POST_STATUSES = [
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
] as const satisfies readonly PostStatus[];

/**
 * ═══ ⚠️ THE BUDGET IS DERIVED FROM ROWS. THERE IS NO COUNTER. ══════════════
 *
 * `User.trialPostsUsed` exists in the schema and is a TOMBSTONE: nothing reads
 * it and nothing writes it. `incrementPostUsage` (lib/plan.ts) has been an
 * empty no-op for some time, so the column has been frozen in production —
 * 1 of 188 users is non-zero and the maximum value anyone holds is 2. Switching
 * the gate onto that column would have handed every account an unlimited trial.
 *
 * A count of rows is right where a counter is wrong, for four independent
 * reasons, and no schema change was needed to get it:
 *
 *   1. IT COUNTS PUBLICATION, NOT CREATION. Both historic increment sites were
 *      post-CREATE routes, so a scheduled post that never published still
 *      burned a slot.
 *   2. THE SETTLE PATH IS DELIBERATELY RE-ENTRANT. The publish-outcome effects
 *      are documented safe to run more than once and genuinely do run again
 *      when a PARTIALLY_PUBLISHED post is repaired to PUBLISHED. An
 *      `increment: 1` there would double-count the same video. Counting rows
 *      cannot: the row is the same row. A retry is likewise free.
 *   3. ONE VIDEO TO FOUR PLATFORMS IS ONE POST, STRUCTURALLY. Fan-out lives in
 *      `ScheduledPostTarget`; this counts `ScheduledPost`. Nothing drifts when
 *      a fifth platform is integrated.
 *   4. A DERIVED COUNT CANNOT GO STALE. A counter already did.
 *
 * ═══ THE SELECT FRAGMENT, AND WHY IT TAKES EXACTLY FIVE ROWS ═══════════════
 * The gate is evaluated by `effectivePlan`, which is PURE and SYNCHRONOUS and
 * called from roughly thirty places. So the budget has to arrive inside the
 * same `select` the plan fields do, or every one of those call sites becomes an
 * extra round trip. It does: this fragment rides along in
 * `EFFECTIVE_PLAN_SELECT` (lib/plan.ts).
 *
 * `take: TRIAL_FREE_POSTS` is not an approximation. The predicate only ever
 * asks "are there at least five?", and the window below is a LOWER BOUND on
 * `createdAt` — so every in-window post is newer than every out-of-window one.
 * Ordering newest-first and taking five therefore returns the five best
 * candidates: if five in-window posts exist at all, these are they. The read
 * stays O(5) on an account with ten thousand posts.
 */
export const TRIAL_POSTS_SELECT = {
  // Spread to a MUTABLE array: Prisma's generated `in` filter is `PostStatus[]`,
  // and a `readonly` tuple is not assignable to it.
  where: { status: { in: [...TRIAL_COUNTED_POST_STATUSES] } },
  orderBy: { createdAt: "desc" as const },
  take: TRIAL_FREE_POSTS,
  select: { createdAt: true as const },
};

/** The shape `TRIAL_POSTS_SELECT` produces. */
export interface TrialCountedPost {
  createdAt: Date;
}

/**
 * How many of the trial's five videos this account has actually posted, capped
 * at five (which is all any caller needs — the predicate is `>= 5` and the copy
 * renders "N of 5 left").
 *
 * ═══ ⚠️ THE WINDOW, AND WHY IT IS A LAUNCH BLOCKER WITHOUT IT ══════════════
 * A LIFETIME count would wall the most loyal users hardest. `creatorTrialGrantedAt`
 * is stamped by `lib/plan/creator-trial-grant.ts` when a user who resolves to
 * FREE enables the creator facet — and its documented "gap case" is precisely a
 * LAPSED-TRIAL CREATOR, who by definition already has published history. Count
 * that history and the fresh grant is dead on arrival: they are handed five
 * posts and immediately told they have used five.
 *
 * So the count is scoped to `createdAt >= creatorTrialGrantedAt`.
 *
 * ═══ WHY `createdAt`, AND NOT ANY OTHER DATE ON THE ROW ════════════════════
 * `ScheduledPost` has no `publishedAt`. Of what it does have:
 *   · `updatedAt` is bumped by ANY write, so one touch on a legacy row would
 *     silently re-enter the window and burn a slot.
 *   · `scheduledAt` is user-settable and can be backdated at will.
 *   · `createdAt` is `@default(now())` and never rewritten — monotone and
 *     un-gameable, and a pre-grant row can never satisfy it.
 * The one slack case is a post created just BEFORE a grant that publishes just
 * after: it is free. That errs toward the creator, which is the only direction
 * this may ever be wrong in.
 *
 * ═══ ⚠️ NULL MARKER ⇒ COUNT THE WHOLE LIFETIME ═════════════════════════════
 * `creatorTrialGrantedAt` is null on exactly one population that also has a
 * trial: a FRESH SIGNUP. `app/api/auth/register/route.ts` and `lib/auth.ts`
 * both write `trialEndsAt` in the row-creation write and never touch the
 * marker. For such a row the account's entire history IS its trial window, so
 * lifetime and since-grant are the same number. Every row that acquires a trial
 * LATER — and therefore may hold pre-trial history — stamps the marker in the
 * same write that sets `trialEndsAt`.
 *
 * Both alternatives are real damage: null ⇒ "unlimited" lets every new signup
 * post free forever, and null ⇒ "exhausted" walls every new signup on day 0.
 */
export function countTrialPostsPublished(user: {
  creatorTrialGrantedAt?: Date | null;
  /** Named for the Prisma relation on purpose, so a row selected with
   *  `EFFECTIVE_PLAN_SELECT` is accepted verbatim with no adapter to forget. */
  scheduledPosts?: readonly TrialCountedPost[] | null;
}): number {
  const since = user.creatorTrialGrantedAt;
  const posts = user.scheduledPosts ?? [];
  const inWindow = since
    ? posts.filter((p) => p.createdAt.getTime() >= since.getTime())
    : posts;
  return Math.min(inWindow.length, TRIAL_FREE_POSTS);
}

/**
 * How many EDITS the trial includes — and therefore how many an account may
 * ever have Ripple pay a human editor for while it is trial-funded.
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
 * ═══ 2026-08-13: EDITING NO LONGER COSTS A POST, AND IS STILL BOUNDED ══════
 * Owner, taking credits off the trial: *"doesnt matter if they use or dont use
 * editing"*. Two readings, and the difference is unbounded liability:
 *
 *   1. EDITING MUST NOT CONSUME ONE OF THE FIVE POSTS. Unambiguous, and now
 *      structural rather than promised: the post budget is a count of SETTLED
 *      `ScheduledPost` rows (see {@link TRIAL_FREE_POSTS}) and an edit request
 *      is not a post, so nothing an editor does can move it. There is no shared
 *      currency left for the two budgets to spend out of each other.
 *
 *   2. EDITING IS UNLIMITED DURING THE TRIAL. NOT IMPLEMENTED — deliberately.
 *      At $3.50 an edit against $0 of revenue, an unpaid account with no cap is
 *      an open-ended liability, and the owner's own reason for this constant
 *      existing at all (above) is to bound "the dollar exposure of one trial
 *      account". So the trial keeps a bound, and the bound is the trial's own
 *      videos: FIVE, the same five it may post. A trialing account can have
 *      every video it is entitled to post edited, for free, and cannot request
 *      a sixth edit. That satisfies "editing doesn't cost you a post" without
 *      betting the subsidy on nobody noticing.
 *      ⚠️ THIS IS AN INFERENCE, NOT AN INSTRUCTION — flagged to the owner. If
 *      he genuinely means unlimited, this is the one constant to change.
 *
 * ⚠️ ENFORCED IN UNITS OF EDITS, WHICH IS WHY IT SURVIVED CREDITS' REMOVAL.
 * `lib/editor/trial-subsidy.ts` counts this creator's non-cancelled edit
 * requests under an advisory lock and refuses the sixth — it never consulted a
 * balance, precisely because credits were fungible and a 30-credit grant bought
 * SEVEN edits. Deleting the credit grant therefore did not weaken this cap by
 * one edit; it removed the only thing that could ever have exceeded it.
 */
export const TRIAL_FREE_EDITS = 5;

/** Minimal user shape needed to evaluate the trial gate. */
export interface TrialGateUser {
  adminRole?: string | null;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  plan: string;
  stripeSubscriptionId: string | null;
  /** MARKER that this account HAS a trial. NEVER compared to `now`. */
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
  /** Trial window start — see `countTrialPostsPublished`. */
  creatorTrialGrantedAt?: Date | null;
  /** The at-most-five settled posts from {@link TRIAL_POSTS_SELECT}. */
  scheduledPosts?: readonly TrialCountedPost[] | null;
  /**
   * ⛔ INFORMATIONAL SINCE 2026-08-31. NO PREDICATE IN THIS MODULE READS IT.
   *
   * It was the pre-computed post budget while five posts could end a trial.
   * The owner deleted that ending (*"theres no 5 posts and the trial is
   * over"*), so nothing here consults it — it is kept on the interface because
   * a dozen call sites pass `{ ...user, trialPostsPublished }` object literals
   * built from `EFFECTIVE_PLAN_SELECT`, and because `lib/plan.ts` still reports
   * the number on GET /api/user/plan as a COUNTER the creator reads.
   */
  trialPostsPublished?: number | null;
}

/**
 * ═══ THE ONE PLACE THE TRIAL ENDS ══════════════════════════════════════════
 *
 * Is this trial FINISHED? True when the seven days are up. That is the whole
 * rule.
 *
 * Owner, 2026-08-31, narrowing his own ruling from earlier the same day:
 * *"what do you mean whichever one comes first, it should be 7 days, theres no
 * 5 posts and the trial is over, the person can use normal api posting, they
 * have enough credits for 5 boosted posts"*.
 *
 * ⛔ DO NOT ADD A SECOND CONDITION. Posting is free on every plan, so
 * publications cost Ripple nothing and cannot end a subsidy. The five in
 * {@link TRIAL_FREE_POSTS} describes the credit grant's SIZE and is not a
 * budget anything is allowed to run out of. A creator with five published
 * videos and days left is STILL TRIALING.
 *
 * ⚠️ CALLERS MUST NOT RE-DERIVE THIS. `needsTrialDecision`, `isTrialFunded`,
 * `lib/plan.ts#getPlanStatus` and the decide page all route through here. The
 * rule has been rewritten three times; each time it was a one-line change
 * ONLY because there is exactly one line to change.
 *
 * ⚠️ ASSUMES A TRIAL EXISTS. It does NOT treat a null `trialEndsAt` as an
 * ending — an absent marker means "no trial", not "expired trial", and every
 * caller below short-circuits on it before reaching here. Called with a null
 * marker this answers FALSE, the permissive direction, matching the
 * pre-existing default (see `TrialGateUser`).
 */
export function isTrialOver(
  user: TrialFundedUser,
  now: Date = new Date(),
): boolean {
  const trialEndsAt = creatorRolloutTrialEndsAt(user) ?? user.trialEndsAt;
  return Boolean(trialEndsAt && trialEndsAt.getTime() <= now.getTime());
}

/**
 * True when the user must be force-redirected to /pricing/decide before they
 * can use the rest of the app.
 *
 * The account must HAVE a trial (`trialEndsAt` set), must not have decided yet,
 * and must have no real paid subscription. Given that, the gate fires on
 * {@link isTrialOver} — the CLOCK: `trialEndsAt <= now`.
 *
 * ═══ THE CLOCK, AND ONLY THE CLOCK — TWO SUPERSESSIONS, ONE DAY ════════════
 * Between 2026-08-15 and 2026-08-31 this fired on POST USAGE only, and the
 * docblock here read "THERE IS NO CLOCK. DO NOT ADD ONE BACK." The owner
 * overrode that paragraph on 2026-08-31 (*"When I said there was no clock, I
 * didn't think about the system enough back then. Override that and implement
 * the seven-day trial thing again"*), which briefly made it fire on EITHER
 * bound. Hours later he struck the post half too: *"theres no 5 posts and the
 * trial is over, the person can use normal api posting"*. The 08-15 concern was
 * real and is handled the other way now — the product lied because the COPY
 * named one ending while the CODE enforced another, so the copy names the days
 * (`app/trial-copy.ts`, `lib/support/faqs.ts`) and the days are what fire here.
 *
 * `now` is a real parameter again. Callers that omit it get `new Date()`;
 * `lib/plan.ts` and the tests inject it.
 *
 * A legacy trial with a Stripe subscription is not gated. An accepted rollout
 * trial requires its completion marker, which verified payment healing writes
 * with the paid tier. The two explicit operator grant markers bypass the
 * rollout gate even when its completion marker is missing.
 *
 * `plan` is intentionally not part of the condition: a spent trial keeps
 * `plan: "MAX"` until the next plan-status read persists FREE, so gating must key off the trial fields
 * and the decision flag, not the plan value.
 */
export function needsTrialDecision(
  user: TrialGateUser,
  now: Date = new Date(),
): boolean {
  if (user.adminRole === "ADMIN") return false;
  if (isExplicitPlanGrant(user.stripeSubscriptionId)) return false;
  if (user.plan !== "ADMIN" && user.creatorTrialAcceptedAt) {
    return !user.creatorTrialCompletedAt && !isCreatorRolloutTrialActive(user, now);
  }
  if (user.trialDecisionMade) return false;

  // A legacy trial with a subscription has chosen a plan. The two explicit
  // grant markers returned above also bypass the rollout branch.
  if (user.stripeSubscriptionId) return false;

  // ADMIN plan is granted manually and never trial-gated.
  if (user.plan === "ADMIN") return false;

  // No trial marker at all → nothing to expire, nothing to decide. A coaching
  // / team-provisioned account never had a trial, so it can never owe the
  // decision that ends one.
  if (!user.trialEndsAt) return false;

  // THE CLOCK. One predicate, one place.
  return isTrialOver(user, now);
}

/**
 * Is this account's paid-tier access being funded by Ripple's free trial right
 * now? TRUE iff it has the trial marker, no explicit grant, is not ADMIN, and
 * {@link isTrialOver} is false — i.e. the seven days have not run out.
 *
 * Deliberately NOT the same question as `needsTrialDecision`, which asks
 * whether the trial is OVER — `trialDecisionMade` is not read here, because a
 * creator who picks Free on day two is still spending Ripple's money for the
 * rest of the week.
 */
export function isTrialFunded(
  user: TrialFundedUser,
  now: Date = new Date(),
): boolean {
  if (user.adminRole === "ADMIN") return false;
  if (isExplicitPlanGrant(user.stripeSubscriptionId)) return false;
  if (user.plan !== "ADMIN" && user.creatorTrialAcceptedAt) return isCreatorRolloutTrialActive(user, now);
  if (user.stripeSubscriptionId) return false;
  if (user.plan === "ADMIN") return false;
  if (!user.trialEndsAt) return false;
  return !isTrialOver(user, now);
}

/**
 * ═══ THE TRIAL BOUNDARY, ASKED AT AN ARBITRARY INSTANT ═════════════════════
 *
 * "Is this account's trial over AS OF `at`, with nobody paying for it?"
 *
 * TRUE iff the account is on Ripple's money (no subscription, not ADMIN, has a
 * trial marker) AND {@link isTrialOver} holds at `at`. It is {@link isTrialFunded}
 * with the last clause inverted and the instant made an argument, so the three
 * short-circuits are deliberately spelled in the identical order: a paying
 * subscriber and an operator-granted ADMIN row both routinely carry a stale
 * `trialEndsAt`, and neither may ever answer TRUE here.
 *
 * ═══ ⛳ ONE FUNCTION, TWO OWNER RULINGS (2026-09-06) ════════════════════════
 * The owner ruled twice about the edge of the trial on the same day, and the
 * two rulings are THE SAME QUESTION ASKED AT TWO DIFFERENT INSTANTS. That is
 * why this takes `at` rather than defaulting to `now`, and why there is one
 * function here rather than two:
 *
 *   · *"for the trial ending the posts that are leftover when the trial ends
 *     shuoldnt go up and should be paused"*
 *     → PUBLISH TIME. `unpaidTrialOverAt(owner, new Date())` — the worker
 *       HOLDS the row instead of publishing it (lib/posts/trial-hold.ts).
 *
 *   · *"for boosted posting it should know if a person is scheudlign a post
 *     outside of their trial period and prevent them from doing that"*
 *     → SCHEDULE TIME. `unpaidTrialOverAt(owner, scheduledAt)` — the route
 *       REFUSES the slot before the row is written (app/api/posts/**).
 *
 * ⛳ THAT SHARED SPELLING IS THE BOUNDARY GUARANTEE, not a tidiness argument.
 * A time the schedule gate ACCEPTS is a time the publish gate cannot pause
 * (absent a later change to `trialEndsAt`), because both evaluate the byte-
 * identical `trialEndsAt <= at`. Two separately-written comparisons — one `<`,
 * one `<=` — would leave a one-instant slot that could be booked and then
 * refused, which is the worst outcome available here.
 *
 * ═══ ⚠️ NO TIMEZONE IS INVOLVED, AND THAT IS THE POINT ═════════════════════
 * `trialEndsAt` and `scheduledAt` are both INSTANTS (Prisma `DateTime`, i.e. a
 * Postgres `timestamp` read back as an absolute epoch millisecond), and this
 * compares them AS instants. Nothing here converts either one to a calendar
 * day, so there is no zone to be wrong about and no DST transition to land on:
 * the comparison gives the same answer in every zone on earth.
 *
 * ⛔ DO NOT "FIX" THIS BY ROUNDING TO THE CREATOR'S LOCAL MIDNIGHT. That is the
 * shape of the `setHours(9)`-in-the-SERVER's-zone defect this repo already
 * shipped once. The only zone this app ever asks a creator for is
 * `DriveWatchFolder.timezone`, and that is a WATCH-FOLDER setting: it is absent
 * for every creator who has never connected a Drive folder, so a day-boundary
 * rule built on it would silently fall back to the server's zone for most
 * accounts — the same defect, reintroduced. An instant comparison needs no
 * fallback because it needs no zone.
 *
 * ⚠️ ALREADY-PAST IS NOT A SPECIAL CASE. `at` in the past answers exactly what
 * it should: a trial that ended yesterday is over, and a slot in the past is
 * outside a trial that has already run out. Callers that care about "the past"
 * (the minimum-lead-time refusals) handle it before reaching here.
 *
 * @param at the instant to judge — `new Date()` at publish time, the proposed
 *   `scheduledAt` at schedule time.
 */
export function unpaidTrialOverAt(user: TrialFundedUser, at: Date): boolean {
  if (user.adminRole === "ADMIN") return false;
  if (isExplicitPlanGrant(user.stripeSubscriptionId)) return false;
  if (user.plan !== "ADMIN" && user.creatorTrialAcceptedAt) {
    return !user.creatorTrialCompletedAt && isTrialOver(user, at);
  }
  if (user.stripeSubscriptionId) return false;
  if (user.plan === "ADMIN") return false;
  if (!user.trialEndsAt) return false;
  // THE SAME PREDICATE THE TRIAL ENDS ON, ASKED AT `at` INSTEAD OF NOW.
  return isTrialOver(user, at);
}

/**
 * The machine-readable code the boosted schedule-time refusal answers with,
 * alongside `BOOSTED_MIN_LEAD_TIME` on the same route.
 */
export const BOOSTED_BEYOND_TRIAL_CODE = "BOOSTED_BEYOND_TRIAL";

/**
 * ═══ THE SENTENCE A CREATOR SEES WHEN THEY BOOK BOOSTED PAST THEIR TRIAL ═══
 *
 * Owner, 2026-09-06: *"for boosted posting it should know if a person is
 * scheudlign a post outside of their trial period and prevent them from doing
 * that"*.
 *
 * ⛳ IT TELLS THEM WHAT TO DO, TWICE, BECAUSE THERE ARE GENUINELY TWO EXITS —
 * move the post inside the trial, or buy a plan. A refusal that named only the
 * upsell would be a paywall on a creator who merely picked the wrong Tuesday.
 *
 * ⚠️ IT DELIBERATELY NAMES NO DATE. Rendering "your trial ends on the 14th"
 * server-side requires a timezone, and this app does not know the creator's
 * (see {@link unpaidTrialOverAt}). The route returns `trialEndsAt` as an ISO
 * instant beside this sentence so the BROWSER renders the date in the viewer's
 * own zone — the same split the neighbouring lead-time refusal already uses for
 * `earliestAt`.
 *
 * ⛔ NOT `trialEndedReason()` (lib/plan.ts). That sentence says the trial HAS
 * ended, and here it typically has NOT — a creator on day two booking a slot
 * for next month gets this. Telling them their live trial is over would be a
 * false statement at the exact moment they are deciding whether to pay.
 */
export function boostedBeyondTrialReason(): string {
  return (
    "Boosted posting is covered by your free trial, and this time falls after " +
    "your trial ends. Pick a time inside your trial, or choose a plan to book " +
    "boosted posts beyond it."
  );
}

/**
 * ═══ IS THIS ACCOUNT RUNNING ON FREE-TRIAL MONEY RIGHT NOW? ════════════════
 *
 * The predicate behind everything the owner subsidises. It answers exactly one
 * question — "is this user's paid-tier access being funded by Ripple rather
 * than by the user?" — and it is deliberately NOT the same question as
 * `needsTrialDecision`, which asks whether the trial is OVER.
 *
 * TRUE iff ALL THREE hold:
 *   1. NO subscription id at all. Any truthy value counts as committed: a real
 *      `sub_...`, the `admin-override` sentinel, `dual-account-max`. This is the
 *      SAME truthiness test `needsTrialDecision` uses two functions up, on
 *      purpose — a comped or operator-granted account is somebody's deliberate
 *      decision, not a free trial, and must never be metered as one.
 *   2. `trialEndsAt` is SET — the marker that this account HAS a trial at all.
 *      An ABSENT field reads as "no trial" and short-circuits FALSE before any
 *      date is compared, exactly like the gate above.
 *   3. {@link isTrialOver} is FALSE — the seven days have not run out.
 *
 * ═══ THE CLOCK IS THE WHOLE ANSWER HERE TOO (owner, 2026-08-31) ════════════
 * This predicate has now been all three things in seventeen days: DATE-based
 * until 2026-08-15, BUDGET-based until 2026-08-31, briefly BOTH, and
 * date-based again since — *"it should be 7 days, theres no 5 posts and the
 * trial is over"*. It asks {@link isTrialOver}, the same predicate that ends
 * the trial for `needsTrialDecision`, because trial-funded and trial-over are
 * the same fact seen from two sides: Ripple pays for the seven days it
 * promised and not an hour more.
 *
 * ⚠️ THE DOLLAR EXPOSURE IS BOUNDED BY EDITS, NOT BY POSTS, and always was.
 * Posting is free on every plan (the posting partnership covers it), so the
 * post count never bounded any spend. The one consumer that touches money is
 * `lib/editor/trial-subsidy.ts`: `assertTrialEditBudget` caps a trial-funded
 * account at `TRIAL_FREE_EDITS` (5) NON-CANCELLED `EditRequest` rows,
 * LIFETIME-per-account, under a per-creator advisory lock, with no date filter
 * anywhere. The ceiling is 5 x $3.50 = $17.50 per account, and dropping the
 * post bound did not move it by a cent. Every other consumer gets STRICTLY
 * LESS from a `true`: `isCreditMeteredUser` / `debitCreditsInTx` /
 * `rollUserCycle` leave the account unmetered and GRANT NOTHING;
 * `isProTierFeatureEligible`, `requirePlanAccess`, `redirectIfMissingAccess`
 * and `evaluateDriveWatchPlan` all DENY when true.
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
  /** A real full admin is never subject to a creator trial boundary. */
  adminRole?: string | null;
  trialDecisionMade?: boolean;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  /** Any truthy value ⇒ committed ⇒ NOT trial-funded. See above. */
  stripeSubscriptionId: string | null;
  /** Marker that this account HAS a trial. NEVER compared to `now`. */
  trialEndsAt: Date | null;
  /**
   * ⚠️ OPTIONAL, AND ONLY `"ADMIN"` IS EVER READ — the same operator-tier
   * exemption `needsTrialDecision` applies two functions up.
   *
   * This was NOT needed while the predicate was date-based, and that is exactly
   * how the hole opened. An operator-granted ADMIN row that happens to carry a
   * stale `trialEndsAt` used to fall out at `trialEndsAt > now` being false; now
   * that a past date means nothing, it would read as trial-funded forever and
   * every `isTrialFunded`-guarded feature gate (`isProTierFeatureEligible`,
   * `requirePlanAccess`, `evaluateDriveWatchPlan`) would DENY an admin.
   * Caught by `lib/drive/__tests__/plan-gate.test.ts`'s "allows an ADMIN owner".
   *
   * In practice the admin route also writes the `admin-override` sentinel into
   * `stripeSubscriptionId`, which short-circuits above — but relying on that is
   * relying on two columns agreeing, and this is the one that NAMES the tier.
   * Every current caller passes an `EffectivePlanUser`, which already has it.
   */
  plan?: string | null;
  /**
   * ⛔ INFORMATIONAL SINCE 2026-08-31 — see {@link TrialGateUser}. Settled
   * posts this trial has published (`countTrialPostsPublished`). No predicate
   * in this module reads it; it ends nothing.
   */
  trialPostsPublished?: number | null;
  /** Trial window start — see `countTrialPostsPublished`. */
  creatorTrialGrantedAt?: Date | null;
  /** The at-most-five settled posts from {@link TRIAL_POSTS_SELECT}. */
  scheduledPosts?: readonly TrialCountedPost[] | null;
}

/**
 * ═══ V2: THE FREE PLAN WAS RETIRED (owner ruling, 2026-08-11) ══════════════
 *
 * "Currently everyone needs to be moved to LITE when V2 goes live, no matter
 * what plan they're on, unless it's a free plan. There will no longer be a
 * free plan. For Free Plan users when they log in, show a screen that says
 * you must upgrade... Except for admin plans. Admin plans stay admins."
 *
 * `prisma/manual/20260814120000_v2_all_users_to_lite.sql` handles the
 * migration half (PRO/MAX → LITE, FREE and ADMIN left alone). This is the
 * app-behaviour half: any CREATOR whose stored plan is FREE must be walled
 * off at `/pricing/decide` until they pick a paid plan — no matter how they
 * got to FREE (a lapsed, already-decided trial, or a legacy FREE row) and
 * regardless of `trialDecisionMade`.
 *
 * ⚠️ DELIBERATELY A SEPARATE PREDICATE FROM `needsTrialDecision`, NOT AN EDIT
 * TO IT. `needsTrialDecision` has a pinned, extensively-tested contract that
 * a MADE decision (`trialDecisionMade: true`) is never re-gated — that
 * contract is still correct for its own question ("is the trial-end decision
 * outstanding?"). This predicate answers a different, unconditional question
 * ("is the free plan itself still valid?") and callers OR the two together.
 *
 * ⚠️ THE COACHING CARVE-OUT KEYS ON `isCoachingAccount`, THE COLUMN THAT NAMES
 * IT — never on `trialEndsAt !== null` again. `lib/team/provision.ts`
 * auto-provisions org staff (coaches) on the FREE default with no trial ever
 * set — "a coach is an org-side role, not a creator subscription, so it must
 * never consume or require a plan tier" — and `trialEndsAt: null` LOOKED like a
 * proxy for that. It is not: BOTH live writers of a FREE creator row NULL the
 * same column, so the date test exempted exactly the two cohorts the wall is
 * for and nobody else.
 *   · `deactivatePro` (app/api/stripe/webhook/route.ts) writes
 *     `{ plan: "FREE", trialEndsAt: null }` for a CANCELLED EX-CUSTOMER.
 *   · the anti-recycle guard (lib/connected-account/trial-fingerprint.ts)
 *     writes `{ plan: "FREE", trialEndsAt: null, trialDecisionMade: true }`
 *     for a CAUGHT TRIAL-RECYCLER.
 * Both then also short-circuit `needsTrialDecision` at its own `!trialEndsAt`
 * check, so nothing else was left to gate them: FREE, 3 posts/day, forever.
 */
export interface FreePlanUser {
  plan: string;
  /** `User.isCoachingAccount` — an org-side seat, never a creator subscription. */
  isCoachingAccount: boolean;
}

export function needsFreePlanUpgrade(user: FreePlanUser): boolean {
  return user.plan === "FREE" && !user.isCoachingAccount;
}
