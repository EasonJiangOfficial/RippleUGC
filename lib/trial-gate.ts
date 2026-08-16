/**
 * Trial-end forced pricing decision gate.
 *
 * When a user spends the trial's 5 posted videos, the plan is NOT
 * auto-downgraded and the user is NOT charged. Instead the app blocks them
 * until they make an explicit choice on the pricing decision page
 * (/pricing/decide):
 *   - Downgrade to Free  → plan = FREE,  trialDecisionMade = true
 *   - Continue with paid → Stripe checkout → plan = PRO/MAX, trialDecisionMade = true
 *
 * This module holds the single source of truth for "must this user decide?".
 * It is pure where possible so the rule can be unit-tested without a DB.
 *
 * ⚠️ THERE IS NO CLOCK (owner ruling, 2026-08-15). `trialEndsAt` is only the
 * marker that an account HAS a trial. Nothing in this module compares it to
 * `now`.
 */

/**
 * How many posts the trial includes before the decision is forced.
 *
 * Owner (V2): "the first 5 videos posting for free … after that it triggers the
 * decide page". The trial is ONE budget — 5 posted videos. There is no day
 * bound. `trialEndsAt` marks that a trial exists; it is not an expiry.
 *
 * ═══ THE TRIAL IS NOT CREDIT-METERED (owner, 2026-08-13) ═══════════════════
 * Verbatim: *"honestly just dont even do credits for the trial, just do 5 posts
 * actually posted, doesnt matter if they use or dont use editing, they post 5
 * with autowarmup or autoposting across all platfroms if they want and then
 * they get the decision screen"*.
 *
 * The trial USED to be funded by a credit grant at registration
 * (`grantTrialCredits`, lib/credits/trial-grant.ts — DELETED by that ruling),
 * which made the budget a BALANCE. It is now a COUNT, and the difference is the
 * whole design:
 *
 *   · NOTHING IS GRANTED. A trialing account has no CreditAccount, no balance,
 *     no meter, and no credit check — outside the credit system exactly the way
 *     LITE is (`isCreditMeteredUser`, lib/credits/plans.ts). Modelling the trial
 *     as "a metered account that happens to hold 30 credits" is the same
 *     damaging regression lib/credits/plans.ts's header forbids for LITE.
 *   · PLATFORM FAN-OUT IS FREE. The old grant multiplied 5 posts by
 *     `TRIAL_PLATFORM_COUNT` because each platform target cost credits. One
 *     video to four platforms is now ONE of the five, full stop — it is one
 *     `ScheduledPost` row.
 *   · EDITING DOES NOT CONSUME A POST. The edit budget is a SEPARATE quantity
 *     with its own enforcement — see {@link TRIAL_FREE_EDITS}.
 *
 * ═══ "POSTS ACTUALLY POSTED", AND WHY IT IS DERIVED, NOT COUNTED ═══════════
 * The budget is spent by posts that GENUINELY WENT OUT, and it is read as a
 * live COUNT of settled `ScheduledPost` rows — see
 * `countTrialPostsPublished` (lib/trial-posts.ts) for the status set and the
 * reasoning. There is deliberately NO counter column any more:
 *
 *   · `User.trialPostsUsed` was incremented at post CREATION, so a post that
 *     was scheduled and then FAILED to publish burned a trial slot — charging
 *     the creator for our failure. A derived count cannot do that.
 *   · A counter has to be incremented exactly once. The settle path
 *     (`runPublishOutcomeEffects`) is idempotent BY DESIGN and runs again when
 *     a PARTIALLY_PUBLISHED post is later repaired to PUBLISHED, so an
 *     `increment: 1` there would double-count. A count of rows cannot.
 *   · It was measurably wrong in the wild. In the production clone, 159 of 160
 *     trial users sat at 0 and the one non-zero row read 2 against 124
 *     genuinely-published posts.
 */
export const TRIAL_FREE_POSTS = 5;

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
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
  /**
   * How many posts this account has ACTUALLY POSTED during the trial — a live
   * count of settled `ScheduledPost` rows from `countTrialPostsPublished`
   * (lib/trial-posts.ts), NOT a stored counter.
   *
   * ⚠️ RENAMED FROM `trialPostsUsed` (2026-08-13), and the rename is the point.
   * The old name matched `User.trialPostsUsed`, a column incremented at post
   * CREATION by `incrementPostUsage` — so it counted posts a creator had
   * STARTED, and a post that was scheduled and then failed to publish burned a
   * trial slot. "Used" and "posted" were quietly different facts and the name
   * hid it. The column is now a tombstone: nothing reads it and nothing writes
   * it (see lib/trial-posts.ts).
   *
   * ⚠️ STILL OPTIONAL ON PURPOSE. A dozen call sites build a `TrialGateUser`
   * from a Prisma `select` (`EFFECTIVE_PLAN_SELECT`,
   * `CREDIT_EFFECTIVE_PLAN_SELECT`, lib/va, lib/team, lib/scheduling …) and
   * most cannot supply this — it is a COUNT QUERY now, not a column they can
   * add to a `select`. Making it REQUIRED would not make those call sites
   * correct, it would only make them not compile. Absent reads as 0, i.e. the
   * date-only behaviour those callers already had, so a caller that has not
   * opted in is unchanged rather than newly wrong.
   */
  trialPostsPublished?: number | null;
}

/**
 * Returns true when the user must be force-redirected to the pricing
 * decision page before they can use the rest of the app.
 *
 * The user must have a trial at all (`trialEndsAt` set), must not have decided
 * yet, and must have no real paid subscription. Given that, exactly ONE thing
 * fires the gate:
 *   - USAGE: `trialPostsPublished >= TRIAL_FREE_POSTS` (the 5 free videos —
 *     posts that ACTUALLY WENT OUT, never posts merely created or scheduled).
 *
 * ═══ THERE IS NO CLOCK. DO NOT ADD ONE BACK. ═══════════════════════════════
 * Owner ruling, 2026-08-15, verbatim: *"for trial contradctions fix them it
 * should be 5 free psots"*. The trial is measured in VIDEOS, not days.
 *
 * This used to ALSO fire on `trialEndsAt <= now`, and that time trigger is what
 * made the product lie: the landing page said "Not a countdown" while the code
 * cut people off on day 7. Three surfaces promised three different things. The
 * fix was to delete the clock, not to reword the promise — so
 * "Not a countdown" is now simply true.
 *
 * `trialEndsAt` SURVIVES, and is still load-bearing, but ONLY as the marker that
 * this account HAS a trial at all (see the `!user.trialEndsAt` check below — a
 * team-provisioned account never gets one). It is no longer an expiry. Nothing
 * may compare it to `now` to end anything. The column and its data are
 * deliberately left in place rather than migrated away.
 *
 * A user on a real Stripe subscription (`stripeSubscriptionId` starting with
 * "sub_") has already committed to a paid plan — they are never gated. The
 * "admin-override" sentinel is likewise treated as a real subscription so
 * manually-granted Pro/Admin accounts are never gated.
 *
 * `plan` is intentionally not part of the condition: an expired trial keeps
 * `plan: "MAX"` (no auto-downgrade), so gating must key off the trial dates
 * and the decision flag, not the plan value.
 */
export function needsTrialDecision(
  user: TrialGateUser,
  now: Date = new Date(),
): boolean {
  if (user.trialDecisionMade) return false;

  // A real paid subscription, or the admin-override sentinel, means the user
  // is committed — never gate them, regardless of trial dates.
  if (user.stripeSubscriptionId) return false;

  // ADMIN plan is granted manually and never trial-gated.
  if (user.plan === "ADMIN") return false;

  // No trial date at all → nothing to expire, nothing to decide. Checked BEFORE
  // the post count on purpose: a coaching / team-provisioned account never had a
  // trial (lib/team/provision.ts sets no `trialEndsAt`), so however many posts it
  // makes, there is no trial for it to have used up.
  if (!user.trialEndsAt) return false;

  // USAGE trigger — the 5 free videos are spent. Absent count reads as 0.
  // This is the ONLY trigger. `now` is deliberately unused: see the docblock.
  return (user.trialPostsPublished ?? 0) >= TRIAL_FREE_POSTS;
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
}

export function isTrialFunded(
  user: TrialFundedUser,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  now: Date = new Date(),
): boolean {
  if (user.stripeSubscriptionId) return false;
  // ADMIN is granted manually and is never on Ripple's trial money — the same
  // operator-tier exemption `needsTrialDecision` applies. See `plan`'s note.
  if (user.plan === "ADMIN") return false;
  // TRUTHINESS, not `!== null` — an absent column must read as "no trial",
  // exactly as `needsTrialDecision` and `resolveEffectivePlan` both do.
  if (!user.trialEndsAt) return false;
  // BUDGET, not clock. `now` is deliberately unused — see the docblock.
  return (user.trialPostsPublished ?? 0) < TRIAL_FREE_POSTS;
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
