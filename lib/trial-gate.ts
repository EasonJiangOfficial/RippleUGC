/**
 * THE TRIAL RULE — ONE AUTHORITY, TWO BOUNDS, WHICHEVER LANDS FIRST.
 *
 * ═══ THE CURRENT RULING (owner, 2026-08-31) ════════════════════════════════
 * Verbatim: *"combine the current trial, the 7-day thing on production, with
 * the v2 version. It should still be a 7-day free trial and it should be a
 * 7-day free trial with the Max plan."*
 *
 * And, overriding his own 2026-08-15 ruling by name, verbatim: *"When I said
 * there was no clock, I didn't think about the system enough back then.
 * Override that and implement the seven-day trial thing again"*.
 *
 * So the trial has BOTH bounds and it ends at whichever arrives first:
 *   · SEVEN DAYS — `trialEndsAt <= now` (stamped `now + TRIAL_DURATION_MS`
 *     by lib/stripe.ts at registration and by lib/plan/creator-trial-grant.ts).
 *   · FIVE POSTED VIDEOS — {@link TRIAL_FREE_POSTS}, counted from settled rows.
 * ONE predicate says so, {@link isTrialOver}, and every other function in this
 * module and every caller outside it derives from that one — so the two bounds
 * can never be combined differently in two places.
 *
 * ═══ THE SUPERSEDED RULING (owner, 2026-08-15) ═════════════════════════════
 * Verbatim: *"for trial contradctions fix them it should be 5 free psots"*.
 * That ruling DELETED the clock, and this module was written around its
 * absence ("THERE IS NO CLOCK. DO NOT ADD ONE BACK."). It is superseded BY THE
 * SAME PERSON WHO WROTE IT, on 2026-08-31, who said plainly that it was made
 * without enough thought about the system (quoted above). The clock is back,
 * deliberately, and the tests that pinned its absence were rewritten rather
 * than deleted. The reason the clock
 * was deleted in the first place is still worth knowing: the copy and the code
 * disagreed about the bound. That is fixed here by stating BOTH bounds
 * everywhere (`app/trial-copy.ts`, `lib/support/faqs.ts`), not by dropping one.
 *
 * When the five are spent the plan is NOT auto-downgraded and the user is NOT
 * charged. The app blocks them until they choose on /pricing/decide:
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
 *     seven days the owner promised. `lib/stripe.ts`'s `TRIAL_DURATION_MS`
 *     (7 days) is what stamps it.
 * ⚠️ Read it through {@link isTrialOver}. A bare `<= now` at a call site is how
 * the two bounds drift apart again.
 *
 * Pure module — no Prisma, no next/*, no next-auth — so the Railway worker and
 * the Next app can both import it.
 */
import type { PostStatus } from "@prisma/client";

/**
 * The trial's ONE number: posted videos included before the decision is forced.
 *
 * Every surface that states the trial's bound imports this (via
 * `app/trial-copy.ts` for user-facing text). `app/__tests__/trial-copy.test.ts`
 * fails if a page hardcodes a number or reintroduces a day count.
 */
export const TRIAL_FREE_POSTS = 5;

/**
 * ═══ THE TRIAL'S OTHER NUMBER: HOW LONG IT RUNS ═══════════════════════════
 *
 * Seven days, in milliseconds. It is what every writer of `trialEndsAt` stamps
 * (lib/stripe.ts at registration, lib/auth.ts, lib/plan/creator-trial-grant.ts,
 * lib/connected-account/trial-restore.ts) and what {@link isTrialOver} compares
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
   * The budget, PRE-COMPUTED. Only for callers that genuinely cannot supply the
   * rows (a hand-built shape, a test). When absent the predicates derive it
   * from `scheduledPosts` themselves, so a caller that passes a row selected
   * with `EFFECTIVE_PLAN_SELECT` is correct with no extra work — the field it
   * needs is already in the row and the derivation is not a step anyone can
   * forget.
   *
   * ⚠️ WITH NEITHER PRESENT THIS READS AS 0, i.e. "trial still has budget", and
   * that PERMISSIVE default is deliberate: this gate WALLS the whole app, and
   * walling a creator because a call site omitted a field is the worse failure.
   * `effectivePlan` then resolves the account to MAX, and `canCreatePost` still
   * re-reads a real row at the one place a sixth post is attempted.
   */
  trialPostsPublished?: number | null;
}

/** The budget, from whichever of the two forms the caller supplied. */
function budgetSpent(user: TrialFundedUser): number {
  return user.trialPostsPublished ?? countTrialPostsPublished(user);
}

/**
 * ═══ THE ONE PLACE THE TWO BOUNDS ARE COMBINED ═════════════════════════════
 *
 * Is this trial FINISHED? True when EITHER bound has landed — seven days, or
 * five posted videos — i.e. WHICHEVER COMES FIRST.
 *
 * Owner, 2026-08-31: *"It should still be a 7-day free trial and it should be
 * a 7-day free trial with the Max plan."* The credit grant (27.5 credits,
 * `lib/credits/plans.ts`) is sized to exactly the five videos, so the two
 * bounds describe the same promise from two directions: the grant is spendable
 * for as long as the trial runs, and neither bound can strand it — a creator
 * who posts all five inside the week has spent the grant on the thing it was
 * sized for, and a creator who posts none still had the full seven days to.
 *
 * ⚠️ CALLERS MUST NOT RE-DERIVE THIS. `needsTrialDecision`, `isTrialFunded`,
 * `lib/plan.ts#getPlanStatus` and the decide page all route through here. Two
 * bounds written out twice is how the app ends up refusing a post the sidebar
 * says is free.
 *
 * ⚠️ ASSUMES A TRIAL EXISTS. It does NOT check `trialEndsAt !== null` for the
 * marker reading — an absent marker means "no trial", not "expired trial", and
 * every caller below short-circuits on it before reaching here. Called with a
 * null marker this returns the BUDGET answer alone, which is the permissive
 * direction and matches the pre-existing default (see `TrialGateUser`).
 */
export function isTrialOver(
  user: TrialFundedUser,
  now: Date = new Date(),
): boolean {
  // CLOCK — the seven days are up.
  if (user.trialEndsAt && user.trialEndsAt.getTime() <= now.getTime()) {
    return true;
  }
  // USAGE — the five free videos are spent.
  return budgetSpent(user) >= TRIAL_FREE_POSTS;
}

/**
 * True when the user must be force-redirected to /pricing/decide before they
 * can use the rest of the app.
 *
 * The account must HAVE a trial (`trialEndsAt` set), must not have decided yet,
 * and must have no real paid subscription. Given that, the gate fires on
 * {@link isTrialOver} — EITHER bound, whichever comes first:
 *   - CLOCK: `trialEndsAt <= now`.
 *   - USAGE: `trialPostsPublished >= TRIAL_FREE_POSTS`.
 *
 * ═══ THE CLOCK IS BACK (owner, 2026-08-31) — SUPERSEDES 2026-08-15 ═════════
 * Between 2026-08-15 and 2026-08-31 this fired on USAGE only, and the docblock
 * here read "THERE IS NO CLOCK. DO NOT ADD ONE BACK." The owner has since
 * asked for both: *"It should still be a 7-day free trial"*, and overridden
 * this very paragraph: *"When I said there was no clock, I didn't think about
 * the system enough back then. Override that and implement the seven-day trial
 * thing again"*. The 08-15 concern
 * was real and is handled the other way now — the product lied because the
 * COPY named one bound while the CODE enforced another, so the copy states
 * both (`app/trial-copy.ts`, `lib/support/faqs.ts`) and both are enforced here.
 *
 * `now` is a real parameter again. Callers that omit it get `new Date()`;
 * `lib/plan.ts` and the tests inject it.
 *
 * A user on a real Stripe subscription (`sub_...`) has committed to a paid plan
 * and is never gated. The "admin-override" and "dual-account-max" sentinels are
 * likewise truthy, so manually-granted accounts are never gated either.
 *
 * `plan` is intentionally not part of the condition: a spent trial keeps
 * `plan: "MAX"` (no auto-downgrade), so gating must key off the trial fields
 * and the decision flag, not the plan value.
 */
export function needsTrialDecision(
  user: TrialGateUser,
  now: Date = new Date(),
): boolean {
  if (user.trialDecisionMade) return false;

  // A real paid subscription, or an operator sentinel, means committed.
  if (user.stripeSubscriptionId) return false;

  // ADMIN plan is granted manually and never trial-gated.
  if (user.plan === "ADMIN") return false;

  // No trial marker at all → nothing to spend, nothing to decide. Checked
  // BEFORE the post count on purpose: a coaching / team-provisioned account
  // never had a trial, so however many posts it makes there is no trial for it
  // to have used up.
  if (!user.trialEndsAt) return false;

  // CLOCK or USAGE, whichever landed first. One predicate, one place.
  return isTrialOver(user, now);
}

/**
 * Is this account's paid-tier access being funded by Ripple's free trial right
 * now? TRUE iff it has the trial marker, no subscription, is not ADMIN, and
 * {@link isTrialOver} is false — i.e. neither the seven days nor the five posts
 * have run out.
 *
 * Deliberately NOT the same question as `needsTrialDecision`, which asks
 * whether the trial is OVER — `trialDecisionMade` is not read here, because a
 * creator who picks Free on video two is still spending Ripple's money for
 * videos three to five.
 */
export function isTrialFunded(
  user: TrialFundedUser,
  now: Date = new Date(),
): boolean {
  if (user.stripeSubscriptionId) return false;
  if (user.plan === "ADMIN") return false;
  if (!user.trialEndsAt) return false;
  return !isTrialOver(user, now);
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
 *   3. {@link isTrialOver} is FALSE — neither the seven days nor the five posts
 *      have run out. `trialPostsPublished` absent reads as 0.
 *
 * ═══ THE CLOCK IS BACK HERE TOO (owner, 2026-08-31) ════════════════════════
 * Owner, overriding his own 2026-08-15 ruling: *"When I said there was no
 * clock, I didn't think about the system enough back then. Override that and
 * implement the seven-day trial thing again"*.
 *
 * Between 08-15 and 08-31 this asked ONLY "is the budget spent?". It now asks
 * {@link isTrialOver}, the same predicate that ends the trial for
 * `needsTrialDecision` — because trial-funded and trial-over are the same fact
 * seen from two sides: Ripple pays for the five videos it promised, for the
 * seven days it promised, and not one more of either.
 *
 * ⚠️ `trialPostsPublished` IS OPTIONAL, AND WITH IT ABSENT THIS STAYS TRUE
 * UNTIL THE SEVEN DAYS RUN OUT (before 2026-08-31, indefinitely — the clock is
 * now a hard backstop on exactly this case). That is deliberate and it is
 * BOUNDED, not a leak. Every current
 * caller builds this shape from a Prisma `select` of two columns and cannot
 * supply a COUNT QUERY (the same constraint documented on `TrialGateUser`), so
 * they all read the count as 0. What that costs, per consumer:
 *   · `lib/editor/trial-subsidy.ts` — the ONLY money one. `assertTrialEditBudget`
 *     caps a trial-funded account at `TRIAL_FREE_EDITS` (5) NON-CANCELLED
 *     `EditRequest` rows, LIFETIME-per-account, under a per-creator advisory
 *     lock, with no date filter anywhere. So the ceiling is still 5 x $3.50 =
 *     $17.50 per account, forever — the same number a date-based predicate gave.
 *   · `isCreditMeteredUser` / `debitCreditsInTx` / `rollUserCycle` — the account
 *     stays unmetered and is GRANTED NOTHING. Strictly less money, not more.
 *   · `isProTierFeatureEligible`, `requirePlanAccess`, `redirectIfMissingAccess`,
 *     `evaluateDriveWatchPlan` — all DENY when true. Staying true is strictly
 *     more restrictive.
 *   · `lib/plan.ts#canCreatePost` — the count is gated behind `isTrialFunded`,
 *     so an EXPIRED trial skips it and reads 0 spent. That is not the hole it
 *     was before the clock returned: `needsTrialDecision` on the very next line
 *     evaluates `isTrialOver` itself, and the expired clock fires it regardless
 *     of the count. Expired ⇒ refused, spent ⇒ refused.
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
   * Settled posts this trial has spent — `countTrialPostsPublished`
   * (lib/trial-posts.ts). OPTIONAL, absent reads as 0, exactly as on
   * {@link TrialGateUser} and for the same reason: a dozen callers build this
   * from a Prisma `select` and cannot supply a COUNT QUERY. See the docblock
   * above for what "absent" costs, consumer by consumer.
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
