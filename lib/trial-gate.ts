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
export function isTrialFunded(
  user: TrialFundedUser,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  now: Date = new Date(),
): boolean {
  if (user.stripeSubscriptionId) return false;
  if (user.plan === "ADMIN") return false;
  if (!user.trialEndsAt) return false;
  return budgetSpent(user) < TRIAL_FREE_POSTS;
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
 *      Truthiness, not a date comparison: it is NOT an expiry any more (see
 *      `needsTrialDecision`), so an ABSENT field reads as "no trial" and a PAST
 *      one reads as "has a trial", exactly like the gate above.
 *   3. The trial's post budget is NOT yet spent — `trialPostsPublished <
 *      TRIAL_FREE_POSTS`. Absent reads as 0.
 *
 * ═══ THERE IS NO CLOCK HERE EITHER (owner ruling, 2026-08-15) ══════════════
 * This used to return `trialEndsAt > now`, which was the last place a DATE
 * ended anything. Trial-funded now ends on the SAME condition that ends the
 * trial — the budget being spent — because those are one fact: Ripple is paying
 * for exactly the five videos it promised, and not one more.
 *
 * ⚠️ `trialPostsPublished` IS OPTIONAL, AND WITH IT ABSENT THIS STAYS TRUE
 * INDEFINITELY. That is deliberate and it is BOUNDED, not a leak. Every current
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
 *   · `lib/plan.ts#canCreatePost` — this one gets STRICTLY BETTER. It gates the
 *     `countTrialPostBudgetUsed` read behind `isTrialFunded`, so a date-based
 *     predicate skipped the count for every past-`trialEndsAt` account and let
 *     it post forever once the clock stopped ending the trial. Staying true
 *     means the 5-post gate actually fires.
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
