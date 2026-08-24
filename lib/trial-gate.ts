/**
 * THE TRIAL RULE — ONE AUTHORITY, ONE NUMBER, NO CLOCK.
 *
 * ═══ THE RULING ════════════════════════════════════════════════════════════
 * Owner, 2026-08-15, verbatim: *"for trial contradctions fix them it should be
 * 5 free psots"*.
 *
 * The trial is FIVE POSTED VIDEOS. It is not seven days. It is not any number
 * of days. Nothing in this module compares a date to `now`, and nothing that
 * imports it may reintroduce one.
 *
 * When the five are spent the plan is NOT auto-downgraded and the user is NOT
 * charged. The app blocks them until they choose on /pricing/decide:
 *   - Downgrade to Free  → plan = FREE,  trialDecisionMade = true
 *   - Continue with paid → Stripe checkout → plan = PRO/MAX, trialDecisionMade = true
 *
 * ═══ WHAT `trialEndsAt` IS NOW ═════════════════════════════════════════════
 * A MARKER, not an expiry. `trialEndsAt !== null` means "this account HAS a
 * trial"; a team-provisioned seat (lib/team/provision.ts) never gets one, and a
 * cancelled ex-customer has it NULLed by the Stripe webhook. The column and its
 * data stay exactly where they are — dropping it would be a migration on a live
 * table for zero behavioural gain, and `lib/stripe.ts`'s `TRIAL_DURATION_MS`
 * still writes it at registration so the marker keeps getting stamped.
 * ⚠️ It is only ever read for TRUTHINESS. Never `<= now`. Never `> now`.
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
function budgetSpent(user: TrialGateUser): number {
  return user.trialPostsPublished ?? countTrialPostsPublished(user);
}

/**
 * True when the user must be force-redirected to /pricing/decide before they
 * can use the rest of the app.
 *
 * The account must HAVE a trial (`trialEndsAt` set), must not have decided yet,
 * and must have no real paid subscription. Given that, exactly ONE thing fires
 * the gate:
 *   - USAGE: `trialPostsPublished >= TRIAL_FREE_POSTS`.
 *
 * ═══ THERE IS NO CLOCK. DO NOT ADD ONE BACK. ═══════════════════════════════
 * This used to ALSO fire on `trialEndsAt <= now`, and that trigger is what made
 * the product lie: the landing page said "Not a countdown" while the code cut
 * people off on day 7, and /pricing and the support bot each claimed something
 * different again. The fix is to DELETE the clock, not reword the promise.
 *
 * `now` is retained in the signature — dozens of tests and callers pass it —
 * and is deliberately unused.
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
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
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

  // USAGE trigger — the five free videos are spent. The ONLY trigger.
  return budgetSpent(user) >= TRIAL_FREE_POSTS;
}

/**
 * Is this account's paid-tier access being funded by Ripple's free trial right
 * now? TRUE iff it has the trial marker, no subscription, is not ADMIN, and the
 * five posts are not yet spent.
 *
 * Deliberately NOT the same question as `needsTrialDecision`, which asks
 * whether the trial is OVER — `trialDecisionMade` is not read here, because a
 * creator who picks Free on video two is still spending Ripple's money for
 * videos three to five.
 */
export function isTrialFunded(user: TrialGateUser): boolean {
  if (user.stripeSubscriptionId) return false;
  if (user.plan === "ADMIN") return false;
  if (!user.trialEndsAt) return false;
  return budgetSpent(user) < TRIAL_FREE_POSTS;
}
