import { creatorRolloutTrialEndsAt, isCreatorRolloutTrialActive, needsCreatorTrialOffer } from "@/lib/plan/creator-trial-rollout";
import { ADMIN_OVERRIDE_SUBSCRIPTION_ID, DUAL_ACCOUNT_SUBSCRIPTION_ID } from "@/lib/plan/grant-markers";
export { ADMIN_OVERRIDE_SUBSCRIPTION_ID, DUAL_ACCOUNT_SUBSCRIPTION_ID } from "@/lib/plan/grant-markers";
/**
 * Plan enforcement helpers.
 * Call these in API routes before creating posts, campaigns, uploads, or
 * paid-tier features.
 *
 * ORG-STAFF PARITY (#179): Editor/VA team seats are authorized by
 * `BrandTeamMember` rows (see lib/editor/session.ts, lib/va/session.ts) —
 * never by the creator's plan tier. Coaching accounts provisioned for staff
 * (`User.isCoachingAccount`) stay on FREE with no trial gate; their org role
 * grants workspace access independently of creator plan tiers.
 */
import { Prisma } from "@prisma/client";
import type {
  Plan as PrismaPlan,
  PostStatus,
  PrismaClient,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";

import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { authOptions } from "@/lib/auth";
import { utcStartOfDay } from "@/lib/date-utc";
import {
  PLAN_LIMITS as MARKETED_PLAN_LIMITS,
  type PlanLimit,
} from "@/lib/plan-features";
import {
  EFFECTIVE_PLAN_SELECT,
  effectiveCreatorPlan,
  effectivePlan,
  type EffectivePlanUser,
  INSPIRATION_PLANS,
  isInspirationEligible,
  isInspirationPlan,
  isMaxTierPlan,
  isProTierFeatureEligible,
  isProTierPlan,
  isResearchAgentEligible,
  isResearchAgentPlan,
  isSoftwareFeatureEligible,
  isSoftwareFeaturePlan,
  MAX_TIER_PLANS,
  PRO_TIER_PLANS,
  RESEARCH_AGENT_PLANS,
  SOFTWARE_FEATURE_PLANS,
} from "@/lib/plan-entitlement";
import { PLAN_TIER_LABELS } from "@/lib/plan-tiers";
import {
  COMMUNITY_FUNDING_ENDS_AT,
  needsExpiredPlanDecision,
  type PlanExpiryUser,
} from "@/lib/plan-expiry";
import { hasInspirationAccess } from "@/lib/inspiration/ugm-access";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { planForPriceId, stripe } from "@/lib/stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";
import {
  needsTrialDecision,
  needsFreePlanUpgrade,
  isTrialFunded,
  isTrialOver,
  TRIAL_FREE_POSTS,
} from "@/lib/trial-gate";
import { countTrialPostsPublished } from "@/lib/trial-posts";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import { countTrialPostsPublished as countTrialPostsPublishedFromRow } from "@/lib/trial-gate";
import type { PrismaTx } from "@/lib/credits/tx";
// `isCreditMeteredPlan` is still used by `impersonationViewPlanStatus`, which
// is a SYNTHETIC status object for a leader viewing-as: there is no user row,
// no trial, and the plan is a hardcoded MAX — so the tier-level question is the
// right one there. Every REAL user goes through `isCreditMeteredUser`.
import { isCreditExemptUser, isCreditMeteredPlan, isCreditMeteredUser } from "@/lib/credits/plans";
// The Creator Catalyst wind-down gate. It lives in `lib/credits/effective-plan.ts`
// rather than here because the CREDIT ENGINE and the WORKER need the same
// answer and cannot import this file (next/server + next-auth). One definition,
// four consumers — see the docblocks there.
import {
  communityWindDownPending,
  hasCatalystMembership,
} from "@/lib/credits/effective-plan";
import { offerBoostedSlotPickerIfNewlyEntitled } from "@/lib/plan/boosted-slot-picker";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import { isEditingSurfaceHiddenForPlan } from "@/lib/editor/editing-surface";

/**
 * The plan union, now ALIASED to the single canonical definition in
 * `lib/plan-tiers.ts` rather than hand-written here.
 *
 * It used to be one of four parallel hand-maintained copies of the Prisma enum,
 * kept in sync by convention. That convention had already failed once: the copy
 * in `lib/stripe.ts` was missing `LITE` and nothing caught it. `lib/plan-tiers.ts`
 * asserts equivalence with Prisma's `Plan` in BOTH directions at compile time,
 * so a schema change now fails the build in exactly one place with a message
 * that names the missing tier.
 *
 * Re-exported (not just imported) because a large number of modules already do
 * `import type { Plan } from "@/lib/plan"` — this keeps that import path valid.
 */
export type { PlanTier } from "@/lib/plan-tiers";
export type Plan = import("@/lib/plan-tiers").PlanTier;

/**
 * The RAW database plan — the Prisma enum, which still carries the ULTRA
 * tombstone that spec Q17 removed from the product (see lib/plan-tiers.ts).
 *
 * Re-exported here so the many modules that already import plan types from this
 * module can name "what the column can hold" without reaching for
 * `@prisma/client` directly. Anything holding one of these should narrow with
 * {@link planTierFromDb} (or pass it through {@link effectivePlan}, which
 * narrows on the way out) before branching on it.
 */
export type DbPlan = PrismaPlan;

/**
 * Sentinel `stripeSubscriptionId` written by the admin PATCH route when an
 * operator manually grants PRO/MAX/ADMIN with no real Stripe subscription.
 * It is non-null (so trial-gate / downgrade logic treats the user as
 * "subscribed") but is NOT a real `sub_` id, so `syncPlanFromStripe` skips
 * it — there is no Stripe subscription to reconcile against and a sync must
 * never clobber an operator's manual grant back to FREE.
 */

/**
 * Sentinel `stripeSubscriptionId` written when a dual-account creator opt-in
 * (POST /api/user/enable-creator) places a qualifying manager/owner staff or
 * org-owner row on the PERMANENT MAX plan (owner directive: staff who create a
 * creator account start on Max, forever — not a spendable free trial).
 *
 * It is handled EXACTLY like {@link ADMIN_OVERRIDE_SUBSCRIPTION_ID}: non-null so
 * `needsTrialDecision` (lib/trial-gate.ts) and `effectivePlan` treat the user as
 * "subscribed" (plan=MAX never demotes to FREE at trial-end), but NOT a real
 * `sub_` id, so `syncPlanFromStripe` skips it — there is no Stripe subscription
 * to reconcile and a sync must never clobber this grant back to FREE.
 * `isRealStripeSubscriptionId` returns false for it, so every "real payer" gate
 * (checkout, billing, reconcile) already classifies it as a non-Stripe grant.
 */

export type LimitCheckResult =
  | { allowed: true }
  | { allowed: false; reason: string };

/**
 * Backend enforcement limits, keyed by the upper-case `Plan` discriminator.
 *
 * SINGLE SOURCE OF TRUTH: the Free/Pro/Max numbers are RE-EXPORTED from the
 * canonical, marketed `PLAN_LIMITS` in lib/plan-features.ts — never redefined
 * here. This is the fix for the historical drift where this module and
 * plan-features.ts disagreed (the enforced and marketed Max limits diverged).
 * They are now mechanically the same object; ADMIN (unlimited) is the only key added on top
 * of the three billable tiers. A test (lib/__tests__/plan-limits-agree.test.ts)
 * pins that the two modules agree for every tier.
 */
const ADMIN_LIMIT: PlanLimit = {
  campaigns: Infinity,
  postsPerDay: Infinity,
  refreshesPerDay: Infinity,
};

export const PLAN_LIMITS = {
  FREE: MARKETED_PLAN_LIMITS.free,
  /**
   * LITE has a REAL, INDEPENDENT canonical row (lib/plan-features.ts), not the
   * `MARKETED_PLAN_LIMITS.free` alias the credit-ledger unit left here as a
   * fail-closed placeholder.
   *
   * ⬅️ ITS CAPS ARE NOW OWNER NUMBERS (2026-08-08): 40 posts/day and unlimited
   * normal campaigns, so `LITE_LIMITS_ARE_PROVISIONAL` is `false`. Two fields on
   * that row — `campaigns`… no longer a cap at all, and `refreshesPerDay` — are
   * the remaining agent-chosen ones; see the per-field notes there.
   *
   * ═══ WHAT MAKES LITE REACHABLE, AND WHAT STILL DOES NOT ═══════════════════
   * The three blockers this comment used to list have gone from three to ONE:
   *   1. ✅ RESOLVED. `planForPriceId` (lib/stripe.ts) returns
   *      `LITE | PRO | MAX | null` and reads `STRIPE_LITE_PRICE_MONTHLY` /
   *      `_YEARLY` — PRO and MAX are matched FIRST so a misconfigured id can
   *      never be captured by the cheaper tier.
   *   2. ✅ RESOLVED. The admin PATCH route's `z.enum` offers LITE
   *      (app/api/admin/route.ts).
   *   3. ⚠️ STILL TRUE, AND IT IS THE ONE THAT MATTERS. `LITE` IS NOT IN THE
   *      PRODUCTION DATABASE'S `Plan` ENUM (verified read-only against pg_enum
   *      on 2026-07-31: the physical type holds exactly FREE, PRO, ULTRA, MAX,
   *      ADMIN). Writing `plan = 'LITE'` against production TODAY still fails at
   *      the database. The migration that adds it is WRITTEN and committed —
   *      `prisma/migrations/20260730000000_hyper_credits`, which runs
   *      `ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'LITE' BEFORE 'PRO'` — and
   *      has NOT been applied. It must land before any of this is reachable.
   *
   * ⚠️ AND A FOURTH THING THAT IS NOT A BLOCKER BUT IS A PREREQUISITE: no LITE
   * price exists IN STRIPE. The env vars are read, but the owner has to create
   * the product before a checkout can produce one.
   */
  LITE: MARKETED_PLAN_LIMITS.lite,
  PRO: MARKETED_PLAN_LIMITS.pro,
  MAX: MARKETED_PLAN_LIMITS.max,
  ADMIN: ADMIN_LIMIT,
} as const satisfies Record<Plan, PlanLimit>;

/**
 * ═══ PLAN RESOLUTION NOW LIVES IN lib/plan-entitlement.ts ══════════════════
 * `effectivePlan`, `EFFECTIVE_PLAN_SELECT`, `EffectivePlanUser` and the tier
 * policy sets were EXTRACTED to `@/lib/plan-entitlement` and are re-exported
 * here unchanged, so every existing `from "@/lib/plan"` import keeps working.
 *
 * The move is a dependency fix, not a redesign: THIS module imports
 * `next/server`, `next-auth`, `@/lib/auth` and `@/lib/session`, which makes it
 * unimportable from the Railway worker and from `lib/va/managed-creator.ts`
 * (whose cleanliness `lib/scheduling/__tests__/import-boundary.test.ts` asserts
 * transitively). `isVaManagedFulfilmentActive` needs `effectivePlan` +
 * `isProTierPlan`; pulling them from a leaf module is what lets it have them
 * without dragging Next.js into the worker bundle.
 *
 * ⚠️ Do NOT re-inline these here, and do NOT add a `next/*`, `next-auth`,
 * `@/lib/prisma` or `@/lib/session` import to `lib/plan-entitlement.ts` — either
 * one re-arms the exact bundle failure this split removed.
 */
export {
  EFFECTIVE_PLAN_SELECT,
  effectiveCreatorPlan,
  effectivePlan,
  INSPIRATION_PLANS,
  isInspirationEligible,
  isInspirationPlan,
  isMaxTierPlan,
  isProTierFeatureEligible,
  isProTierPlan,
  isResearchAgentEligible,
  isResearchAgentPlan,
  isSoftwareFeatureEligible,
  isSoftwareFeaturePlan,
  MAX_TIER_PLANS,
  PRO_TIER_PLANS,
  RESEARCH_AGENT_PLANS,
  SOFTWARE_FEATURE_PLANS,
};
export type { EffectivePlanUser };

function formatLimit(limit: number): string {
  return limit === Infinity ? "unlimited" : String(limit);
}

function todayWindow(now = new Date()) {
  const start = utcStartOfDay(now);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

export function isRealStripeSubscriptionId(
  subscriptionId: string | null | undefined,
): subscriptionId is string {
  return typeof subscriptionId === "string" && subscriptionId.startsWith("sub_");
}

async function countPostsCreatedToday(userId: string): Promise<number> {
  const { start, end } = todayWindow();
  return prisma.scheduledPost.count({
    where: {
      userId,
      videoId: { not: null },
      createdAt: { gte: start, lt: end },
    },
  });
}

/*
 * TOMBSTONE (2026-08-08): `countWarmupSessionsCreatedToday(userId)` lived here.
 * It counted today's `EngagementSession` rows of sessionType "pre-post" /
 * "post-post" for a user's accounts, and was the live counter behind
 * `canCreateWarmupSession` (below). Both went with the in-app warmup product.
 */

/**
 * ⛔ TOMBSTONE — THE TRIAL'S IN-FLIGHT METER, DELETED 2026-08-31.
 *
 * `TRIAL_IN_FLIGHT_POST_STATUSES` and `countTrialPostsInFlight` lived here to
 * add SCHEDULED / PENDING_APPROVAL / PUBLISHING rows to the trial's DISPLAYED
 * post budget, so the sidebar's "N of your 5 free videos left" agreed with the
 * meter `canCreatePost` admitted against.
 *
 * Both ends of that are gone. `canCreatePost` stopped counting posts when the
 * trial narrowed to the clock alone (`isTrialOver`, lib/trial-gate.ts), and the
 * sidebar row it fed was replaced by the day countdown. The `count` was still
 * being issued on every `GET /api/user/plan` for every trial account, for four
 * payload numbers (`trialPostsUsed` / `trialPostsLimit` / `postsUsed` /
 * `postsLimit`, plus the derived `postsRemaining`) that no client read.
 *
 * ⚠️ {@link TRIAL_FREE_POSTS} ITSELF SURVIVES and is not affected: it is the
 * SIZE of the 27.5-credit grant (five videos edited and posted on the boosted
 * rail) and it is still rendered by the FAQ, the help bot, the admin roster and
 * the landing card. What is deleted is only the per-request query that fed
 * counters nothing rendered.
 */

/**
 * `EFFECTIVE_PLAN_SELECT` plus the two columns the Creator Catalyst wind-down
 * gate reads. Spread at the CALL SITE, never folded into the shared constant —
 * that select is mirrored key-for-key by `lib/credits/effective-plan.ts` and
 * `lib/scheduling/destination.ts` under two drift sentinels, and it is loaded
 * by ~30 reads that have no use for these fields.
 */
const WIND_DOWN_PLAN_SELECT = {
  ...EFFECTIVE_PLAN_SELECT,
  adminRole: true,
  planExpiresAt: true,
  isCoachingAccount: true,
} as const;

/**
 * ⛳ IS THIS ROW A CREATOR CATALYST MEMBER STILL INSIDE THE WIND-DOWN WINDOW?
 *
 * The `opts.communityWoundDown` argument for every `effectivePlan` call in this
 * file, resolved once, here, so no route re-derives the date rule.
 *
 * ⚠️ THE MEMBERSHIP READ IS GATED BEHIND THE PURE HALF, WHICH IS FREE. A row
 * with no scheduled `planExpiresAt` — everybody healthy, and everybody at all
 * after 2026-09-15 — never reaches the query. That is what keeps the override
 * off the cost of `GET /api/user/plan`, one of the hottest endpoints here.
 */
async function communityWoundDownFor(
  userId: string,
  user: PlanExpiryUser,
): Promise<boolean> {
  if (!communityWindDownPending(user)) return false;
  return hasCatalystMembership(userId);
}

export async function canCreatePost(userId: string): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    // ⛳ TWO FIELDS BEYOND THE PLAN SELECT, and they are the whole reason the
    // walls below can be evaluated here: `isCoachingAccount` is what exempts an
    // org-side seat (never a creator subscription) and `planExpiresAt` is the
    // recorded end of paid access. `EFFECTIVE_PLAN_SELECT` itself is shared by
    // ~30 call sites and stays as it is.
    select: WIND_DOWN_PLAN_SELECT,
  });
  if (!user) return { allowed: false, reason: "User not found" };

  // ⛳ THE CREATOR CATALYST WIND-DOWN. A member inside the window resolves to
  // LITE, so `PLAN_LIMITS[plan].postsPerDay` below is 40 rather than MAX's 100
  // or PRO's 60 (owner, 2026-09-06: *"Force LITE anyway — I want the cost off my
  // books"*). It degrades cleanly: the refusal is `postsToday >= limit`, a
  // CREATION-time meter only, so nothing already scheduled is touched and a
  // member who is at 50 today simply cannot create a 51st.
  const plan = effectiveCreatorPlan(user as EffectivePlanUser & { adminRole?: string | null }, {
    communityWoundDown: await communityWoundDownFor(userId, user),
  });

  // ══════════════════════════════════════════════════════════════════════════
  // THE LAPSED TRIAL — the SERVER-SIDE backstop for the decision wall.
  //
  // Placed in `canCreatePost` rather than at the two post-creation routes for
  // the usual reason: this is the shared gate BOTH of them already call (it is
  // where `incrementPostUsage` used to be called from too), so one guard here
  // cannot be forgotten by a third creation path added later.
  //
  // ⚠️ IT IS `needsTrialDecision`, NOT A SECOND COPY OF THE RULE — so the
  // server refuses exactly when the client `TrialGate` would redirect, and the
  // two can never drift into a state where the app says "choose a plan" and
  // the API says "sure, post another one".
  //
  // ⚠️ EVALUATED UNCONDITIONALLY. It must NOT be wrapped in `isTrialFunded`:
  // that predicate goes false the moment `trialEndsAt` passes, i.e. for exactly
  // the population that owes a decision, so wrapping the refusal in it would
  // skip the lapsed-trial cohort entirely — they would fall through to
  // `PLAN_LIMITS.free.postsPerDay` and script 3 posts a day forever, on a tier
  // V2 says no longer exists, while the client was redirecting them.
  //
  // ⛔ NO POST COUNT IS TAKEN HERE ANY MORE (owner, 2026-08-31: *"it should be
  // 7 days, theres no 5 posts and the trial is over, the person can use normal
  // api posting, they have enough credits for 5 boosted posts"*). This used to
  // read `countTrialPostBudgetUsed(userId)` under an advisory lock and hand it
  // to `needsTrialDecision`, because five settled posts ended the trial. They
  // no longer end anything, posting on the API rail costs Ripple nothing, and
  // a query whose answer cannot change the verdict is pure latency.
  // ══════════════════════════════════════════════════════════════════════════
  if (user.adminRole !== "ADMIN" && needsTrialDecision(user)) {
    return {
      allowed: false,
      reason: trialEndedReason(),
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // THE OTHER TWO WALLS — ONE PREDICATE SET DECIDES ENTITLEMENT, NOT TWO.
  //
  // `getPlanStatus` ORs THREE predicates into the `needsDecision` the client
  // reads: `needsTrialDecision` (above), `needsFreePlanUpgrade` and
  // `needsExpiredPlanDecision`. This gate carried only the first, so the UI and
  // the API disagreed about the same fact — and this gate is the one that
  // decides whether a video actually goes out.
  //
  // MEASURED on a cancelled subscriber (`deactivatePro` writes `plan: "FREE"`,
  // app/api/stripe/webhook/route.ts): `getPlanStatus` → `needsDecision: true`
  // (walled at /pricing/decide), `canCreatePost` → `{allowed: true}` with
  // `PLAN_LIMITS.free.postsPerDay = 3`. A non-paying account kept a working
  // three-posts-a-day tier on the API rail. `needsFreePlanUpgrade`'s own
  // docblock (lib/trial-gate.ts) already names this exact hole — "FREE, 3
  // posts/day, forever" — for the two cohorts that NULL `trialEndsAt` and so
  // short-circuit `needsTrialDecision`: a cancelled ex-customer and a caught
  // trial-recycler.
  //
  // ⛳ THE TRIAL CARVE-OUT IS COPIED FROM `getPlanStatus`, NOT REINVENTED. A
  // creator mid-trial STORES `FREE` and resolves to MAX, so the free-plan wall
  // must not fire while Ripple is still paying for them. `isTrialFunded` is the
  // same predicate that guards it there.
  //
  // ⚠️ NOT FOLDED INTO `needsTrialDecision`. Each predicate answers its own
  // question and OR-ing them is what keeps all three contracts intact — the
  // same reasoning written out at the `needsDecision` composition below.
  // ══════════════════════════════════════════════════════════════════════════
  if (
    user.adminRole !== "ADMIN" &&
    !isTrialFunded(user) &&
    needsFreePlanUpgrade({
      plan: user.plan,
      isCoachingAccount: user.isCoachingAccount,
    })
  ) {
    return { allowed: false, reason: planDecisionRequiredReason() };
  }
  if (
    user.adminRole !== "ADMIN" &&
    needsExpiredPlanDecision({
      creatorTrialAcceptedAt: user.creatorTrialAcceptedAt,
      creatorTrialCompletedAt: user.creatorTrialCompletedAt,
      planExpiresAt: user.planExpiresAt,
      plan: user.plan,
      isCoachingAccount: user.isCoachingAccount,
    })
  ) {
    return { allowed: false, reason: planDecisionRequiredReason() };
  }

  const limit = PLAN_LIMITS[plan].postsPerDay;
  if (limit === Infinity) return { allowed: true };

  const postsToday = await countPostsCreatedToday(userId);
  if (postsToday >= limit) {
    return {
      allowed: false,
      reason: `Daily post limit reached (${postsToday}/${limit}). Try again tomorrow.`,
    };
  }

  return { allowed: true };
}

/**
 * The sentence `canCreatePost` returns once the trial's days are up.
 *
 * ⚠️ RENAMED FROM `trialPostBudgetSpentReason` AND REWRITTEN, 2026-08-31. It
 * read *"You have posted all 5 videos in your free trial"*, which was the
 * ending the owner deleted: *"theres no 5 posts and the trial is over, the
 * person can use normal api posting"*. A refusal that names the wrong reason
 * sends the creator looking for a post budget that does not exist.
 *
 * ⛔ The day count is interpolated from `TRIAL_DURATION_MS`, never typed.
 *
 * ═══ WHAT WAS DELETED WITH IT ═════════════════════════════════════════════
 * `remainingTrialPosts` / `TrialPostAllowance` / `trialPostBudgetExtraReason`
 * / `countTrialPostBudgetUsed` / `trialPostBudgetLockKey`. They existed for
 * ONE job: `POST /api/posts/batch-plan` needed the QUANTITY of trial slots
 * left, because a yes/no gate at 4/5 used would admit a 50-item batch and
 * overshoot the five. With no five to overshoot, a batch of fifty from a
 * trialing creator is fifty free API posts, which is what the owner said they
 * may have. The advisory lock went with them — it serialised a read whose
 * answer no longer decides anything.
 */
export function trialEndedReason(): string {
  return `Your ${TRIAL_TOTAL_DAYS} day free trial has ended. Choose a plan to keep posting.`;
}

/**
 * The sentence `canCreatePost` returns for the OTHER two decision walls — a
 * creator on the retired FREE plan, and one whose recorded paid access has run
 * out.
 *
 * ⚠️ IT MUST NOT SAY "TRIAL". Both cohorts here may never have had one (a
 * legacy FREE row, a cancelled subscriber), and a refusal that names the wrong
 * reason sends the creator looking for something that does not apply to them.
 * It names the same destination the client wall does, /pricing/decide, in
 * words: choose a plan.
 */
export function planDecisionRequiredReason(): string {
  return "Your plan has ended. Choose a plan to keep posting.";
}


/** How much of today's posting allowance is left. */
export interface DailyPostAllowance {
  /** `PLAN_LIMITS[effectivePlan].postsPerDay`. `Infinity` for ADMIN. */
  readonly limit: number;
  /** Rows created today WITH a video — the meter `canCreatePost` reads. */
  readonly usedToday: number;
  /** `limit - usedToday`, floored at 0. `Infinity` when uncapped. */
  readonly remaining: number;
}

/**
 * ⛳ HOW MANY MORE POSTS FIT IN TODAY — the QUANTITY behind `canCreatePost`.
 *
 * `canCreatePost` answers a yes/no, which is all a single-post create needs.
 * A BATCH needs the number: `POST /api/posts/batch-plan` submits up to 50 rows
 * at once and must plan the ones that fit rather than refusing all of them
 * because the last one did not (lib/planner/batch-plan.ts `allocateDayCap`).
 *
 * ⚠️ IT IS THE **SAME METER**, DELIBERATELY, AND NOT A SECOND ONE. Both the
 * limit (`PLAN_LIMITS[plan].postsPerDay` on the EFFECTIVE plan) and the usage
 * (`countPostsCreatedToday`, i.e. rows created today whose `videoId` is not
 * null) are the identical reads `canCreatePost` performs. A parallel counter
 * here — "batch rows used today" — would be a cap that disagrees with the one
 * every other create path enforces, and the disagreement would surface as a
 * creator being refused by one path and allowed by the other on the same day.
 *
 * A missing user is `remaining: 0`, matching `canCreatePost`'s fail-CLOSED
 * `{ allowed: false }` for the same input.
 */
/**
 * The batch gate's view of an allowance: how many more fit today, or `null`
 * when the plan is uncapped.
 *
 * `BatchHandoffGate.remainingPostsToday` (lib/planner/batch-handoff.ts) is
 * `number | null`, and `Infinity` is not `null` — passing the raw
 * {@link DailyPostAllowance} through, or `remaining` unguarded, is how an
 * uncapped plan gets quoted a finite cap. One function so the two call sites
 * (`POST /api/posts/batch-plan`, `GET /api/inspiration/ask/proposal/[id]`)
 * cannot disagree, and a third cannot get it wrong.
 */
export function batchGateRemaining(a: DailyPostAllowance): number | null {
  return Number.isFinite(a.remaining) ? a.remaining : null;
}

export async function remainingPostsToday(
  userId: string,
): Promise<DailyPostAllowance> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: WIND_DOWN_PLAN_SELECT,
  });
  if (!user) return { limit: 0, usedToday: 0, remaining: 0 };

  // The wind-down override, for the SAME reason `canCreatePost` applies it: this
  // is the QUANTITY behind that yes/no, and a quota display that disagreed with
  // the gate would tell a wound-down member they have 100 posts and then refuse
  // the 41st. `remaining` is already clamped at 0 below.
  const plan = effectiveCreatorPlan(user as EffectivePlanUser & { adminRole?: string | null }, {
    communityWoundDown: await communityWoundDownFor(userId, user),
  });
  const limit = PLAN_LIMITS[plan].postsPerDay;
  if (limit === Infinity) {
    return { limit: Infinity, usedToday: 0, remaining: Infinity };
  }

  const usedToday = await countPostsCreatedToday(userId);
  return { limit, usedToday, remaining: Math.max(0, limit - usedToday) };
}


/**
 * The minimal Prisma surface `canCreateCampaign` reads. Defaults to the shared
 * singleton; the open-campaign finish-commit passes the interactive-transaction
 * client (`tx`) so the cap count runs INSIDE the advisory-locked transaction —
 * a pure hardening of the same check (semantics unchanged), never a new gate.
 * `Pick<PrismaClient, ...>` accepts both the singleton and a `TransactionClient`
 * (their `user`/`campaign` delegates are the same types).
 */
type CampaignCapDb = Pick<PrismaClient, "user" | "campaign">;

export async function canCreateCampaign(
  userId: string,
  db: CampaignCapDb = prisma,
): Promise<LimitCheckResult> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectiveCreatorPlan(user);
  const limit = PLAN_LIMITS[plan].campaigns;
  if (limit === Infinity) return { allowed: true };

  // Only the creator's OWN active campaigns count toward the plan cap. Archived
  // campaigns are a soft, reversible state (see lib/campaign-archive.ts) and
  // JOINED brand/community program replicas (masterCampaignId set) are not the
  // creator's own campaigns — neither may block creating a new one (owner bug
  // 2026-07-02: joining open programs must never eat the campaign quota).
  //
  // ⛳⛳ THIS IS THE ENFORCEMENT POINT FOR THE OWNER'S 2026-09-02 CAPS — LITE 3,
  // PRO 5, MAX unlimited (*"limit the pro UGC deals to Just Five total, boosted
  // or normal. Also for the light plan, limited to three"*). Between 2026-08-08
  // and that date every sold tier was `Infinity` and this count was reachable
  // only by FREE; it is live for LITE and PRO again.
  //
  // ⛔ ONE COUNTER, NOT TWO. This counts a creator's OWN active deals whatever
  // their fulfilment — a BOOSTED deal is one of these rows with
  // `fulfilment = BOOSTED`, so it is already inside this number. The boosted
  // constants (`INCLUDED_BOOSTED_CAMPAIGNS`, `BOOSTED_CAMPAIGN_CEILING`) slice
  // this total; they never extend it. PRO is 5 deals of which up to 3 may be
  // boosted, never 5 + 3. Do not add a second count here.
  const { getActiveCampaignCount } = await import("@/lib/campaign-archive");
  const campaignCount = await getActiveCampaignCount(userId, db);
  if (campaignCount >= limit) {
    return {
      allowed: false,
      // ⛳ IT NAMES THE PLAN, WHAT THEY HOLD, AND THE CAP — never a bare "limit
      // reached". A creator refused here is usually one who was ALREADY over
      // the cap when it changed, so the sentence has to answer "why now?".
      //
      // ⛔ IT NO LONGER SAYS "Delete a UGC deal". Nothing in this product
      // deletes a deal to make room, and telling a creator to is how a pricing
      // change turns into lost work. ARCHIVING is the real, reversible move
      // (lib/campaign-archive.ts): the deal keeps every post, video, account
      // and payment, and comes back automatically on upgrade.
      reason:
        `${PLAN_TIER_LABELS[plan]} includes ${formatLimit(limit)} UGC Deal${limit === 1 ? "" : "s"}, ` +
        `boosted or normal, and you have ${campaignCount}. Archive one you have finished, ` +
        `or upgrade for more. Archiving keeps all of its posts and data.`,
    };
  }

  return { allowed: true };
}

/*
 * TOMBSTONE (2026-08-08): `canCreateWarmupSession(userId)` lived here. It read
 * `PLAN_LIMITS[plan].warmupsPerDay` (0 for FREE/LITE → "Auto warmup is
 * available on Pro and Max plans.", 10 PRO, 25 MAX, Infinity ADMIN) and
 * compared it against today's EngagementSession count. Its ONLY caller was
 * `POST /api/accounts/[id]/auto-warmup`, deleted with the in-app warmup product.
 *
 * ✅ FOLLOW-UP DONE (2026-08-08, v2-max-tier lane): `warmupsPerDay` is now gone
 * from `PlanLimit` itself (lib/plan-features.ts) and therefore from
 * `ADMIN_LIMIT` above. It had ZERO consumers after this function went, and was
 * left behind only because a concurrent lane owned lib/plan-features.ts at the
 * time. Read the tombstone on `PlanLimit` before adding a warmup counter back:
 * the partner's phone-farm warmup is billed per post on the credit rail and per
 * bundled BOOSTED campaign, neither of which is a per-day cap.
 */

/**
 * ⚠️ `incrementPostUsage` WAS DELETED HERE (2026-08-13). DO NOT REINTRODUCE IT.
 *
 * It was the only writer of `User.trialPostsUsed`, incrementing it once per
 * post CREATED from POST /api/posts and the Drive batch import. The owner
 * re-specified the trial as *"5 posts actually posted"*, and a
 * creation-time counter cannot express that:
 *
 *   · it burned a trial slot on a post that was scheduled and then FAILED to
 *     publish — charging the creator for our failure;
 *   · it could not be moved to the settle path instead, because
 *     `runPublishOutcomeEffects` is deliberately re-entrant and would
 *     double-count a PARTIALLY_PUBLISHED post later repaired to PUBLISHED.
 *
 * The budget is now DERIVED from `ScheduledPost.status` by
 * `countTrialPostsPublished` (lib/trial-posts.ts) — no counter, no writer, no
 * schema change, and idempotent by construction. `User.trialPostsUsed` is a
 * tombstone column with no reader and no writer.
 *
 * Daily post limits are unaffected: they were always counted from
 * `ScheduledPost.createdAt` and this function never maintained them.
 */

/** Legacy no-op: campaign limits are counted from Campaign rows. */
export async function incrementCampaignUsage(_userId: string): Promise<void> {}

/**
 * Returns the user's current campaign usage + their plan's campaign cap, so the
 * UI can render an accurate "{used}/{limit}" and disable the create button at
 * the limit. `limit` is null for unlimited (ADMIN). Honors active trials (which
 * grant MAX limits) via the same effectivePlan() the backend gate uses.
 */
export async function getCampaignLimit(
  userId: string,
): Promise<{ used: number; limit: number | null }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true },
  });
  if (!user) return { used: 0, limit: 0 };

  const plan = effectiveCreatorPlan(user);
  const rawLimit = PLAN_LIMITS[plan].campaigns;
  // Count only the creator's OWN active campaigns — archived ones and joined
  // brand/community program replicas (masterCampaignId set) don't consume a
  // slot toward the personal cap.
  const { getActiveCampaignCount } = await import("@/lib/campaign-archive");
  const used = await getActiveCampaignCount(userId);
  return { used, limit: rawLimit === Infinity ? null : rawLimit };
}

/**
 * Raw upload gate. Uploads no longer have a separate plan quota, but creating
 * an upload should not let a user bypass the posts/day cap.
 */
export async function canUploadVideo(userId: string): Promise<LimitCheckResult> {
  return canCreatePost(userId);
}

/** Legacy upload counter retained for compatibility with existing callers. */
export async function incrementUploadCount(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { dailyUploadDate: true },
  });

  const today = utcStartOfDay();
  const storedDate = user?.dailyUploadDate ? new Date(user.dailyUploadDate) : null;
  const isToday =
    storedDate !== null &&
    storedDate.getUTCFullYear() === today.getUTCFullYear() &&
    storedDate.getUTCMonth() === today.getUTCMonth() &&
    storedDate.getUTCDate() === today.getUTCDate();

  await prisma.user.update({
    where: { id: userId },
    data: {
      dailyUploadCount: isToday ? { increment: 1 } : 1,
      dailyUploadDate: new Date(),
    },
  });
}

export type SyncPlanResult =
  | { success: true; verifiedUnpaidCustomerId?: string }
  | { success: false; error: string };

/**
 * Syncs the user's plan from Stripe and verifies customer-linked MAX rows
 * whose subscription marker is missing. Handles missed webhooks and maps
 * Stripe price IDs to paid tiers.
 *
 * Concurrency (optimistic lock — no schema migration): we capture the user's
 * `stripeSubscriptionId` and `stripeCustomerId` at read time and gate heals
 * on both. If a concurrent webhook
 * mutated the subscription id between our read and write (e.g. a webhook set
 * plan=FREE while this stale sync would re-write PRO, or vice-versa), the
 * guarded `updateMany` matches 0 rows and we abort instead of clobbering the
 * fresher state. We do NOT retry — the winning writer already holds the
 * truth. A dedicated `syncedAt`/version column would be a stricter guard but
 * requires a migration; the WHERE-guard is the lock for this batch and a
 * timestamp guard is a possible follow-up.
 *
 * Heal path (FREE-with-customerId, `expectedSubId = null`): the sub-id guard
 * alone compiles to `WHERE stripeSubscriptionId IS NULL`, which two concurrent
 * heal syncs can BOTH satisfy — harmless when they resolve the same plan, but
 * if their `stripe.list` snapshots differ they could write different plans
 * (last-writer-wins). We additionally pin the captured `plan` in the WHERE
 * (`expectedPlan`) so the first writer flips the row off FREE and the second's
 * guard no longer matches — making the heal write single-winner without a
 * schema/version column. A `syncedAt`/version column is the stricter fix.
 */
export async function syncPlanFromStripe(userId: string): Promise<SyncPlanResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      stripeCustomerId: true,
      stripeSubscriptionId: true,
      trialEndsAt: true,
      creatorTrialAcceptedAt: true,
      creatorTrialCompletedAt: true,
    },
  });
  if (!user) return { success: true };

  // The subscription id we observed; every write below is gated on it still
  // matching, so a concurrent webhook can't be silently overwritten.
  const expectedSubId = user.stripeSubscriptionId;
  // The plan we observed. On the heal path the sub-id guard is `IS NULL`
  // (non-exclusive against a second concurrent heal), so we ALSO pin the plan:
  // the first writer moves the row off this plan and the second's guard misses.
  const expectedPlan = user.plan;

  if (user.plan === "ADMIN") return { success: true };
  // (An ULTRA bypass used to sit here, mirroring the webhook's `preserveUltra`:
  // ULTRA was operator-granted so Stripe state must never drive it. Spec Q17 §2
  // deleted the tier and calls that guard dead code — verified 0 ULTRA rows in
  // production. A residual ULTRA row is migrated to MAX by
  // 20260731140000_delete_ultra_plan_tier, which also stamps the
  // `admin-override` sentinel so the MAX branch below still short-circuits it
  // exactly the way the ULTRA branch used to.)
  //
  // A FREE user with NO Stripe customer record has genuinely nothing to sync.
  // But a FREE user WITH a stripeCustomerId may have a real active subscription
  // we missed (dropped/delayed checkout webhook) — fall through to the active-sub
  // lookup so the IS-NULL-guarded write below can heal them to PRO/MAX instead of
  // stranding a paying user on FREE with no retry path. (Codex review HIGH.)
  if (user.plan === "FREE" && !user.stripeSubscriptionId && !user.stripeCustomerId)
    return { success: true };
  if ((user.plan === "PRO" || (user.plan === "MAX" && !user.stripeCustomerId)) && !user.stripeSubscriptionId)
    return { success: true };
  // Manual operator grant — there is no real Stripe subscription to reconcile,
  // and syncing must never downgrade it. See the constant's doc comment.
  if (user.stripeSubscriptionId === ADMIN_OVERRIDE_SUBSCRIPTION_ID)
    return { success: true };
  // Dual-account permanent-MAX grant — same treatment as admin-override: no
  // Stripe subscription exists behind this sentinel, so a sync must never
  // clobber the granted MAX plan back to FREE (a dual-account user who ALSO
  // carries a stripeCustomerId from a past checkout would otherwise fall through
  // to the active-sub lookup and get downgraded). See the constant's doc comment.
  if (user.stripeSubscriptionId === DUAL_ACCOUNT_SUBSCRIPTION_ID)
    return { success: true };
  if (!user.stripeCustomerId) return { success: true };

  try {
    const subscriptions = await stripe.subscriptions.list({
      customer: user.stripeCustomerId,
      status: "active",
      limit: 1,
    });

    const activeSub = subscriptions.data[0];
    if (activeSub) {
      const priceId = activeSub.items.data[0]?.price.id ?? null;
      const plan = priceId ? planForPriceId(priceId) : null;
      if (!plan) {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.INTERNAL_PLAN_SYNC,
          code: ALERT_CODES.STRIPE_UNMAPPED_PRICE_ID,
          message: `Active subscription ${activeSub.id} has unmapped price id ${
            priceId ?? "<none>"
          } — cannot resolve plan tier`,
          context: { userId, subscriptionId: activeSub.id, priceId },
        });
        return { success: true };
      }
      const planExpiresAt = activeSub.cancel_at
        ? new Date(activeSub.cancel_at * 1000)
        : null;

      const syncWrite = {
        where: {
          id: userId,
          stripeSubscriptionId: expectedSubId,
          stripeCustomerId: user.stripeCustomerId,
          plan: expectedPlan,
          ...(user.creatorTrialAcceptedAt && !user.creatorTrialCompletedAt
            ? { creatorTrialAcceptedAt: user.creatorTrialAcceptedAt, creatorTrialCompletedAt: null }
            : {}),
        },
        data: {
          plan,
          stripeSubscriptionId: activeSub.id,
          // A verified paid heal must finish an accepted rollout trial in the
          // SAME conditional write. Its decision gate otherwise ignores the
          // new subscription ID and keeps resolving the paid plan to FREE.
          ...(user.creatorTrialAcceptedAt && !user.creatorTrialCompletedAt
            ? { creatorTrialCompletedAt: new Date() }
            : {}),
          stripePriceId: priceId,
          // Record WHAT IS BILLED, not just which price — the tier alone
          // cannot price a grandfathered subscriber (see lib/pricing-revenue.ts).
          ...(() => {
            const billed = subscriptionBilledAmount(activeSub);
            return {
              stripePriceAmountCents: billed.amountCents,
              stripePriceInterval: billed.interval,
            };
          })(),
          planExpiresAt,
        },
      };
      const { count } = plan === "LITE"
        ? await (await import("@/lib/credits/lite-reset")).syncLitePlanChange(userId, syncWrite)
        : await prisma.user.updateMany(syncWrite);
      if (count === 0) {
        console.warn(
          "[syncPlanFromStripe] Skipped active-sub write — concurrent update won",
          { userId },
        );
      }

      // Re-upgrade auto-restore is DECOUPLED from this sync's plan-write count.
      // The webhook may have already committed the upgraded plan row, in which
      // case this guarded updateMany matches 0 rows (count === 0) — but the
      // user's effective plan IS still the upgrade tier and any downgrade-
      // archived campaigns must still be restored. Gating restore on count > 0
      // silently skipped restore in exactly that webhook-won-the-race case.
      //
      // So we run restore whenever the ACTIVE subscription resolves to an
      // upgrade tier (PRO/MAX). restoreCampaignsOnUpgrade re-reads the user's
      // effective plan + headroom INSIDE its own advisory-lock transaction and
      // only restores DOWNGRADE-archived campaigns up to the headroom — so it's
      // a no-op when there's nothing to restore / no headroom, and it never
      // over-restores even if called redundantly across racing syncs.
      //
      // Lazily imported to avoid a static import cycle (campaign-archive imports
      // effectivePlan + PLAN_LIMITS from this module). Best-effort: a restore
      // failure must NEVER fail the plan sync (the upgrade already succeeded) —
      // swallow + log so the caller still gets success and the next
      // /api/user/plan load re-attempts restore.
      if (plan === "PRO" || plan === "MAX") {
        try {
          const { restoreCampaignsOnUpgrade } = await import(
            "@/lib/campaign-archive"
          );
          await restoreCampaignsOnUpgrade(userId);
        } catch (restoreErr) {
          console.error(
            "[syncPlanFromStripe] campaign auto-restore failed (non-fatal):",
            restoreErr,
          );
        }
      }
      // ⚠️ EVERY PAID TIER, NOT `PRO || MAX`. LITE never entered this branch, so
      // a cancelled LITE subscriber was never downgraded by the backstop — this
      // is its ONLY caller (GET /api/user/plan) and it returned success without
      // writing. Expressed as "anything but FREE" so the next sold tier is
      // covered on the day it is added rather than the day someone notices.
      // ADMIN is already gone — it returns at the top of this function.
    } else if (user.plan !== "FREE") {
      const trialingSubs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "trialing",
        limit: 1,
      });
      const trialingSub = trialingSubs.data[0];
      if (trialingSub) {
        const priceId = trialingSub.items.data[0]?.price.id ?? null;
        const plan = priceId ? planForPriceId(priceId) : null;
        if (!plan) {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.INTERNAL_PLAN_SYNC,
            code: ALERT_CODES.STRIPE_UNMAPPED_PRICE_ID,
            message: `Trialing subscription ${trialingSub.id} has unmapped price id ${
              priceId ?? "<none>"
            } — cannot resolve plan tier`,
            context: { userId, subscriptionId: trialingSub.id, priceId },
          });
          return { success: true };
        }
        const planExpiresAt = trialingSub.cancel_at
          ? new Date(trialingSub.cancel_at * 1000)
          : null;
        const syncWrite = {
          where: {
            id: userId,
            stripeSubscriptionId: expectedSubId,
            stripeCustomerId: user.stripeCustomerId,
            plan: expectedPlan,
          },
          data: {
            plan,
            stripeSubscriptionId: trialingSub.id,
            stripePriceId: priceId,
            // Recorded on a TRIALING sub too: the amount is what they will be
            // billed when the trial converts. Revenue gating is a separate
            // question (costs-per-user zeroes MRR during an active trial).
            ...(() => {
              const billed = subscriptionBilledAmount(trialingSub);
              return {
                stripePriceAmountCents: billed.amountCents,
                stripePriceInterval: billed.interval,
              };
            })(),
            planExpiresAt,
          },
        };
        const { count } = plan === "LITE"
          ? await (await import("@/lib/credits/lite-reset")).syncLitePlanChange(userId, syncWrite)
          : await prisma.user.updateMany(syncWrite);
        if (count === 0) {
          console.warn(
            "[syncPlanFromStripe] Skipped trialing-sub write — concurrent update won",
            { userId },
          );
        }
        return { success: true };
      }

      const graceSubs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "past_due",
        limit: 1,
      });
      if (graceSubs.data.length > 0) return { success: true };

      // A legacy MAX trial can have a Stripe customer but no saved sub ID.
      // Check every status before offering the caller proof of nonpayment:
      // a missed active webhook heals above, while an incomplete or otherwise
      // unresolved subscription keeps the row untouched. Do not let a page's
      // six-second sync timeout count as proof; only this completed response
      // carries the exact customer ID used by the guarded FREE write.
      if (user.plan === "MAX" && expectedSubId === null) {
        const allSubs = await stripe.subscriptions.list({
          customer: user.stripeCustomerId,
          status: "all",
          limit: 100,
        });
        if (allSubs.has_more || allSubs.data.some((sub) =>
          sub.status !== "canceled" && sub.status !== "incomplete_expired"
        )) return { success: true };
        return { success: true, verifiedUnpaidCustomerId: user.stripeCustomerId };
      }

      const { count } = await prisma.user.updateMany({
        where: { id: userId, stripeSubscriptionId: expectedSubId },
        data: {
          plan: "FREE",
          stripeSubscriptionId: null,
          stripePriceId: null,
          // Cleared with the price id — see the webhook's deactivatePro.
          stripePriceAmountCents: null,
          stripePriceInterval: null,
          planExpiresAt: null,
        },
      });
      if (count === 0) {
        // A concurrent webhook changed the subscription id between our read
        // and write — it holds fresher state, so we must NOT cascade the
        // downgrade side effects below.
        console.warn(
          "[syncPlanFromStripe] Skipped downgrade — concurrent update won",
          { userId },
        );
        return { success: true };
      }
      // TOMBSTONE (2026-08-08): a downgrade to FREE used to disable auto-warmup
      // on every connected account here (`autoWarmup: false`) because it was a
      // Pro/Max-only feature — deliberately NOT mirrored on re-activation,
      // since auto-warmup was opt-in and auto-restoring would silently resume
      // warmup on accounts a user had turned off. The column went with the
      // in-app warmup product.
    }
    return { success: true };
  } catch (err) {
    console.error("[syncPlanFromStripe] Failed:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Cancel any active Stripe subscription for a user.
 * Call this before deleting a user to avoid orphaned billing.
 *
 * ═══ TWO SHAPES, ONE PATH ══════════════════════════════════════════════════
 * `atPeriodEnd: false` (THE DEFAULT, and every pre-existing caller) ends the
 * subscription NOW with `prorate: false` — the account-teardown shape, used by
 * `/api/admin`, `/api/admin/brands` and `/api/brand/delete` where the user or
 * brand is going away and there is nothing left to honour.
 *
 * `atPeriodEnd: true` schedules the end instead: the NEXT charge never happens
 * and the already-paid cycle is honoured in full. Added for the V2 merge-day
 * sweep (`scripts/v2-merge-day-lite-migration.mts`), where the customer is
 * staying and only their plan is ending. It is an OPTION here rather than a
 * second helper on purpose — one cancellation path, one place that knows about
 * the `sub_` / sentinel distinction and the customer-wide fallback.
 *
 * ⚠️ IT SWALLOWS STRIPE ERRORS, deliberately (a teardown must not fail a user
 * deletion) and unchanged by this option. A caller that needs to KNOW the
 * cancellation landed must read the subscription back — the merge-day sweep
 * does exactly that.
 */
export async function cancelStripeSubscription(
  userId: string,
  opts: { atPeriodEnd?: boolean } = {},
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { stripeCustomerId: true, stripeSubscriptionId: true },
  });
  if (!user) return;

  const end = (subscriptionId: string) =>
    opts.atPeriodEnd
      ? stripe.subscriptions.update(subscriptionId, {
          cancel_at_period_end: true,
        })
      : stripe.subscriptions.cancel(subscriptionId, { prorate: false });

  try {
    if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
      await end(user.stripeSubscriptionId);
    } else if (user.stripeCustomerId) {
      const subs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "active",
        limit: 10,
      });
      await Promise.all(subs.data.map((sub) => end(sub.id)));
    }
  } catch (err) {
    console.error("[cancelStripeSubscription] Failed:", err);
  }
}

async function requirePlanAccess(
  allowedPlans: readonly Plan[],
  featureName: string,
  /** Replaces the plain `allowedPlans` membership test when a gate needs more
   *  than the plan (the inspiration library's UGM carve-in). */
  admits?: (plan: Plan, userId: string) => Promise<boolean>,
): Promise<{ userId: string | null; error: NextResponse | null }> {
  const { userId, error } = await requireSession();
  if (error) return { userId: null, error };

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: WIND_DOWN_PLAN_SELECT,
  });
  if (!user) {
    return {
      userId: null,
      error: NextResponse.json({ error: "User not found" }, { status: 404 }),
    };
  }

  // ⛳ THE CREATOR CATALYST WIND-DOWN. This is the shared route guard behind
  // `requireProUser` (the VA / managed-creator seats) and `requireInspiration…`,
  // so applying it HERE is what strips a wound-down member's PRO+ feature set
  // in one place rather than per route. LITE is still in
  // `SOFTWARE_FEATURE_PLANS`, so the five software features that survive on
  // LITE survive here too — the override moves the tier, it does not invent a
  // new refusal set.
  const plan = effectiveCreatorPlan(user as EffectivePlanUser & { adminRole?: string | null }, {
    communityWoundDown: await communityWoundDownFor(userId!, user),
  });
  // ⚠️ THE TRIAL-FUNDED DENIAL THAT USED TO SIT HERE IS GONE (owner,
  // 2026-08-31: *"Trial gets max feature set"*). It read "the trial is 5 videos
  // with auto-posting, auto-warmup and auto-editing, not the PRO/MAX feature
  // set" (owner, 2026-08-14) and refused a trial-funded account at every gate
  // even when `allowedPlans` admitted MAX — which is what hid the Inspiration
  // nav row from a trialling creator. The full supersession, with both quotes
  // and the RapidAPI cost note, is recorded on `isProTierFeatureEligible`
  // (lib/plan-entitlement.ts); this guard now simply asks the tier question.
  //
  // A SPENT trial is still refused, and by the right mechanism: `effectivePlan`
  // resolves it to "FREE" through `needsTrialDecision`, and FREE is in none of
  // the allowed sets.
  const allowed = admits
    ? await admits(plan, userId!)
    : allowedPlans.includes(plan);
  if (!allowed) {
    return {
      userId: null,
      error: NextResponse.json(
        { error: `This is a ${featureName} feature. Upgrade to access it.` },
        { status: 403 },
      ),
    };
  }

  return { userId: userId!, error: null };
}

export async function requireProUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  return requirePlanAccess(PRO_TIER_PLANS, "Pro");
}

/**
 * The route guard for a SOFTWARE feature — every sold tier, LITE included.
 *
 * ⚠️ THIS, NOT `requireProUser`, IS THE DEFAULT FOR A NEW FEATURE GATE
 * (owner, 2026-08-15: *"give LITE everything except boosted"*). Reach for
 * `requireProUser` only when the thing behind the gate is a HUMAN doing work
 * (the VA seats) — and for anything credit-metered reach for neither, because
 * `debitCredits` already refuses an account with no balance and LITE is outside
 * the credit system altogether (lib/credits/plans.ts).
 *
 * Inherits `requirePlanAccess`'s trial-funded denial unchanged, so a free trial
 * gains nothing from LITE's widened access — see
 * `isSoftwareFeatureEligible` (lib/plan-entitlement.ts).
 */
export async function requireSoftwareFeatureUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  return requirePlanAccess(SOFTWARE_FEATURE_PLANS, "paid-plan");
}

/**
 * The route guard for the Ripple RESEARCH agent — MAX, ADMIN, and an active
 * trial (owner, 2026-08-31: PRO keeps the inspiration page but not the ripple
 * agent; the trial gets the max feature set).
 *
 * ⛔ NOT `requireMaxUser` below. That guard is a tombstone whose zero-caller
 * property is enforced by `lib/__tests__/plan-pro-max-feature-parity.test.ts`,
 * and reviving it would also revive `MAX_TIER_PLANS` as a feature-gate set.
 * A new rule gets its own named set — see `RESEARCH_AGENT_PLANS`
 * (lib/plan-entitlement.ts) — even though the two currently hold the same two
 * strings: they answer different questions and will move independently.
 *
 * Its client twin is `researchAgentAvailable` on `GET /api/user/plan`, read by
 * `rippleAgentAccess` (lib/agent/ripple-agent-route.ts). Both come from
 * `isResearchAgentEligible`, so admission and the rendered access level cannot
 * disagree.
 */
export async function requireResearchAgentUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  return requirePlanAccess(RESEARCH_AGENT_PLANS, "Max");
}

/**
 * The route guard for the INSPIRATION LIBRARY — PRO, MAX, ADMIN and an active
 * trial (owner, 2026-09-03: *"limit the inspiration page to pro and max plan
 * no lite"*, *"also adjust the gating"*).
 *
 * ⛔ NOT `requireSoftwareFeatureUser`, which is what every one of these routes
 * called until today and which admits LITE. That guard is still the DEFAULT
 * for a new software feature and still correct for Drive batch import, AI
 * Video Feedback, Discord/Slack auto-feedback and view refreshes — the
 * inspiration library is the one row the owner carved back out of it.
 *
 * ⛔ AND NOT `requireProUser`, whose set happens to hold the same three
 * strings. See {@link INSPIRATION_PLANS} (lib/plan-entitlement.ts) for why the
 * rule gets its own named set rather than borrowing one that answers a
 * different question.
 *
 * THIS IS THE SINGLE SERVER GATE FOR THE WHOLE LIBRARY. Every route under
 * `app/api/inspiration/**` calls it, and so does `POST /api/transcribe`, which
 * replays inspiration rows (`TrendVideo` / `PublicCreatorVideo`) and was
 * `requireSession()`-only on the reasoning that the corpus behind it was
 * already open to every sold tier. That reasoning expired today.
 *
 * ⚠️ THE ASK ROUTES STAY STRICTER. They keep `requireResearchAgentUser`
 * (MAX / ADMIN / trial) — PRO gets the library but not the agent (owner,
 * 2026-08-31). Do not "simplify" the three Ask routes onto this guard.
 *
 * Its client twin is `inspirationAvailable` on `GET /api/user/plan` and
 * `GET /api/user/profile`. Both come from `hasInspirationAccess`, so
 * admission and the rendered page cannot disagree.
 */
export async function requireInspirationUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  // ⛳ 2026-09-30: plus a LITE member of User Generated Motion (owner: *"allow
  // students in UGM to have access to inspriatoin library even if theyre on
  // lite"*). The ONE rule is `hasInspirationAccess` (lib/inspiration/ugm-access.ts).
  return requirePlanAccess(INSPIRATION_PLANS, "Pro", (plan, userId) =>
    hasInspirationAccess(userId, plan),
  );
}

/**
 * ⚠️ TOMBSTONE — NO FEATURE GATE MAY CALL THIS (2026-08).
 *
 * As of the PRO/MAX feature-parity pass this has ZERO non-test callers, and
 * that is enforced, not incidental: `lib/__tests__/plan-pro-max-feature-parity.test.ts`
 * walks the tree and fails if any source file outside this module calls it.
 * The owner's directive is that PRO and MAX have the SAME feature access
 * ("insp section, auto editing, auto posting, all the features"), and every
 * tier currently on PRO or MAX bills at the same legacy $49/mo.
 *
 * It is KEPT rather than deleted for two reasons. First, `MAX_TIER_PLANS` is
 * still a meaningful TIER-MEMBERSHIP question (admin, revenue, the still-open
 * portfolio waiver in lib/portfolio/entitlement.ts), and a plan-access guard
 * over that set should exist in one audited place rather than be re-derived
 * inline the day it is needed. Second, deleting it would delete the guard
 * tests that pin its 403 shape, which is how a re-introduced MAX-only gate
 * ends up subtly wrong.
 *
 * If you genuinely need a MAX-only gate again, you must edit the parity guard
 * to say so. That edit is the review, and it is the point.
 */
export async function requireMaxUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  return requirePlanAccess(MAX_TIER_PLANS, "Max");
}

async function redirectIfMissingAccess(allowedPlans: readonly Plan[]): Promise<void> {
  const { redirect } = await import("next/navigation");
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    redirect("/login");
    return;
  }
  // Admin "Log in as": page-level plan gates check the TARGET's plan while a
  // validated act-as claim is live (shared chokepoint —
  // lib/admin/effective-user.ts). No claim → original session id, unchanged.
  const { resolveEffectiveSession } = await import("@/lib/admin/effective-user");
  const { userId } = await resolveEffectiveSession(session);
  if (!userId) {
    redirect("/login");
    return;
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: WIND_DOWN_PLAN_SELECT,
  });
  if (!user) {
    redirect("/login");
    return;
  }
  // The PAGE-level twin of the same wind-down override `requirePlanAccess`
  // applies at the route level. Both or neither: a page that renders while its
  // own API refuses is the drift this pair exists to prevent.
  const plan = effectiveCreatorPlan(user as EffectivePlanUser & { adminRole?: string | null }, {
    communityWoundDown: await communityWoundDownFor(userId, user),
  });
  // See the matching note in requirePlanAccess above: the trial-funded denial
  // was removed here too on 2026-08-31, so a trialling creator reaches a
  // Pro-tier-gated PAGE exactly as a MAX creator does.
  if (!allowedPlans.includes(plan)) {
    redirect(PLAN_BILLING_HREF);
  }
}

export async function redirectIfNotPro(): Promise<void> {
  await redirectIfMissingAccess(PRO_TIER_PLANS);
}

/** ⚠️ TOMBSTONE — see {@link requireMaxUser}. Zero non-test callers, enforced. */
export async function redirectIfNotMax(): Promise<void> {
  await redirectIfMissingAccess(MAX_TIER_PLANS);
}

/** Returns the user's current plan status — used by the frontend. */
export async function getPlanStatus(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...EFFECTIVE_PLAN_SELECT,
      creatorTrialOfferAt: true,
      planExpiresAt: true,
      trialEndsAt: true,
      // `trialPostsUsed` is DELIBERATELY NOT SELECTED — the column is a
      // tombstone (lib/trial-posts.ts). The trial's post budget comes from
      // `countTrialPostsPublished` below.
      trialCampaignsUsed: true,
      trialDecisionMade: true,
      stripeSubscriptionId: true,
      // The coaching carve-out for the V2 free-plan wall (needsFreePlanUpgrade).
      // Read from the column that NAMES it — `trialEndsAt: null` was the old
      // proxy and it exempted cancelled ex-customers instead of coaches.
      isCoachingAccount: true,
      // MEMBERSHIP, not entitlement. `isVaManaged` below is the staff-fulfilment
      // roster flag that replaced the old `isUltra` plan flag (spec Q17 deleted
      // the tier). `VaAssignment.creatorUserId` is @unique, so this optional
      // to-one relation is present exactly when the creator is on the roster.
      managedByVa: { select: { id: true } },
      adminRole: true,
    },
  });
  if (!user) return null;

  // ═══════════════════════════════════════════════════════════════════════════
  // ⚠️ THE TRIAL'S STATE IS A COUNT **AND** A CLOCK — whichever lands first.
  //
  // The 2026-08-15 ruling below ("5 free psots") deleted the clock, and the
  // owner OVERRODE it on 2026-08-31: *"When I said there was no clock, I didn't
  // think about the system enough back then. Override that and implement the
  // seven-day trial thing again"*. Both bounds are live; `isTrialOver`
  // (lib/trial-gate.ts) is the one place they are combined. The paragraph that
  // follows is kept as the history of WHY the count exists — it is not a
  // statement that the clock is gone.
  //
  // Verbatim (2026-08-15, superseded on the clock): *"for trial contradctions
  // fix them it should be 5 free psots"*.
  // These three lines used to read:
  //   isTrialing   = trialEndsAt > now
  //   trialExpired = trialEndsAt <= now
  //   daysLeft     = ceil((trialEndsAt - now) / ONE_DAY)
  // and they are the SERVER SOURCE of the sidebar's "N days left in free trial"
  // countdown — the single most-seen surface in the product, on every page, for
  // every trialing creator. With the clock gone from `needsTrialDecision` that
  // countdown was telling people their trial had ended while the app kept
  // letting them post, and telling people it had days to run when it was one
  // video from over.
  //
  // `daysLeft` is DELETED from the payload rather than zeroed: there is no N,
  // and a field that always reads 0 is an invitation to render "0 days left".
  // Clients render `postsRemaining` (already on this object) instead.
  //
  // `trialEndsAt` is still SELECTED and still returned — it is the marker that
  // this account HAS a trial (a team-provisioned seat never gets one), it is
  // what the sidebar derives its day countdown from CLIENT-side (`trialDaysLeft`,
  // app/trial-copy.ts), and since 2026-08-31 it is compared to `now` again
  // inside `isTrialOver`.
  // ═══════════════════════════════════════════════════════════════════════════
  // The trial's USAGE budget — posts that ACTUALLY went out (lib/trial-posts.ts).
  // Read unconditionally so `trial.postsUsed` / `postsRemaining` below are
  // truthful on every status object, not just for accounts mid-trial. Hoisted
  // above the trial-state block because that block is now derived FROM it.
  // ⛳ DERIVED FROM THE ROW, NOT A SECOND QUERY. `EFFECTIVE_PLAN_SELECT` already
  // carries the at-most-five settled posts (production's post-budget trial), so
  // the sync counter in lib/trial-gate.ts answers from what was just read. V2's
  // version awaited `countTrialPostsPublished(userId)` here, which was one extra
  // round trip AND a second source of truth for the same number.
  const trialPostsPublished = countTrialPostsPublishedFromRow(user);
  const hasTrial = Boolean(user.creatorTrialAcceptedAt || user.trialEndsAt);
  // ⛳ `isTrialFunded`, NOT A BARE MARKER TEST. Is RIPPLE paying for this
  // account's access right now? A PAYING subscriber holding a stale marker (or
  // a STRIPE-NATIVE trial, which is a different thing) must never light up the
  // trial rail — V2 spelled this `hasTrial && !trialBudgetSpent`, which said
  // yes for exactly that cohort.
  const isTrialing = isTrialFunded({ ...user, trialPostsPublished });

  // ═══ THE CREATOR CATALYST WIND-DOWN, RESOLVED ONCE, BEFORE THE TIER ════════
  // `communityWindDownPending` is PURE and reads columns already in hand, so the
  // membership query below is reached only by a row that already carries a
  // scheduled expiry at-or-before the cutoff. That is the same gating this
  // function has always applied to this read — it just now happens earlier,
  // because the TIER depends on it.
  const windDownPending = !user.creatorTrialAcceptedAt && communityWindDownPending(user);
  const catalystMember = windDownPending
    ? await hasCatalystMembership(userId)
    : false;
  const communityWoundDown = windDownPending && catalystMember && !isCreatorRolloutTrialActive(user);

  const planUser = {
    plan: user.plan,
    creatorTrialAcceptedAt: user.creatorTrialAcceptedAt,
    creatorTrialCompletedAt: user.creatorTrialCompletedAt,
    trialEndsAt: user.trialEndsAt,
    stripeSubscriptionId: user.stripeSubscriptionId,
    trialDecisionMade: user.trialDecisionMade,
    // ⛳ THE BUDGET, PASSED. Without it `needsTrialDecision` inside
    // `effectivePlan` reads 0 spent and a creator who has posted all five keeps
    // MAX on this payload — the free-MAX leak, one layer up.
    trialPostsPublished,
  };
  /**
   * The tier BEFORE the wind-down override — i.e. what this account would
   * resolve to on any other day.
   *
   * ⚠️ TWO FIELDS DELIBERATELY STAY ON IT, and both are named in the ruling:
   *   · `editingAvailable` — the composer's `assets` step. Deleting the surface
   *     would make a feature this cohort was using yesterday VANISH with no
   *     explanation; the lapsed-trial shape the code already prescribes is to
   *     RENDER the step and let `isEditRequestEligiblePlan` return its 403 +
   *     upsell (lib/editor/editing-surface.ts explains the presence/eligibility
   *     split at length).
   *   · `needsReconcile` — LITE's campaign cap is 3, so keying the reconcile
   *     wall off the override would BLOCK the app and demand a member archive
   *     campaigns. The owner asked for cost off the books, not for a forced
   *     archive; the posting cap degrades cleanly (creation-time only) and the
   *     campaign cap does not, so only the first moves.
   */
  const storedTierPlan = effectivePlan(planUser);
  const plan = effectiveCreatorPlan({ ...planUser, adminRole: user.adminRole }, { communityWoundDown });
  const isAdmin = user.adminRole === "ADMIN" || plan === "ADMIN";
  /**
   * Is this creator on the VA staff-fulfilment roster? Replaces the old
   * `isUltra` PLAN flag (spec Q17 deleted ULTRA). Deliberately a MEMBERSHIP
   * question: the surfaces that read it — the Drive READY-folder field on the
   * create page, chiefly — are only meaningful for a creator a VA is actually
   * filling for, which was never true of the whole tier and is now not a tier
   * at all. Every PRO/MAX creator gets the ULTRA *entitlements* (isPro/isMax);
   * only rostered creators get the staff-fulfilment UI.
   */
  const isVaManaged = user.managedByVa !== null;
  const isPro = plan === "PRO" || plan === "MAX" || isAdmin;
  const isMax = plan === "MAX" || isAdmin;
  const trialUser = isTrialing;
  // The trial's credit balance — see `creditsRemaining` on the payload below.
  // Trial accounts only; `null` for everybody else. Dynamic import so the
  // credit module is not pulled into every plan read.
  //
  // ⚠️ FAIL-QUIET, LIKE EVERY OTHER CREDIT READOUT. `SidebarCredits` documents
  // the rule: a balance that will not load renders NOTHING, never a 0 — the
  // fail-zero lie tells a funded creator they cannot post. Here the stake is
  // higher, because this payload also carries `needsDecision`, `plan` and the
  // whole nav's entitlements: a credit hiccup must never take the plan read
  // down with it. `null` means "not shown", which the rail already handles.
  const trialCreditsRemaining = trialUser
    ? await import("@/lib/credits/account")
        .then(async (m) => (await m.getCreditBalance(userId)).balanceCredits)
        .catch(() => null)
    : null;
  // ⛳ THE WIND-DOWN SPLITS THIS OBJECT, AND THE SPLIT IS THE ENFORCEMENT.
  // `postsPerDay` follows the OVERRIDE because `canCreatePost` does (40 for a
  // wound-down member). `campaigns` follows the STORED tier because
  // `canCreateCampaign` / `getCampaignLimit` deliberately do NOT apply the
  // override — see `storedTierPlan`. A payload that disagreed with either gate
  // would render a cap the API does not enforce.
  const limits = {
    ...PLAN_LIMITS[plan],
    campaigns: isAdmin
      ? PLAN_LIMITS[plan].campaigns
      : PLAN_LIMITS[storedTierPlan].campaigns,
  };
  const postsToday = await countPostsCreatedToday(userId);
  // Self-heal joined programs the old downgrade bug wrongly archived, BEFORE we
  // compute needsReconcile — otherwise they'd stay archived with no reactivate
  // path. Best-effort; dynamic import avoids the plan<->campaign-archive cycle.
  const { healMisarchivedJoinedCampaigns, getActiveCampaignCount } = await import(
    "@/lib/campaign-archive"
  );
  try {
    await healMisarchivedJoinedCampaigns(userId);
  } catch (err) {
    console.error("[getPlanStatus] joined-campaign heal skipped:", err);
  }

  // Use the same cap scope as reconcile status and its archive transaction.
  // Community programs, open masters, and org roots cannot force this gate.
  const campaignCount = await getActiveCampaignCount(userId);

  // Forced downgrade reconcile: if the user has MORE active campaigns than
  // their effective plan allows (a trial-end or Stripe downgrade left them
  // over-limit), they must pick which to keep before using the app. This is
  // the choke point the ReconcileGate reads, mirroring `needsDecision`.
  // ⚠️⚠️ THIS FLAG IS LIVE FOR PAYING CUSTOMERS AGAIN (2026-09-02). From
  // 2026-08-08 to that date every SOLD tier's cap was `Infinity`, the guard
  // below short-circuited, and this paragraph said "a paying customer is NEVER
  // dragged into the downgrade-reconcile flow. Only FREE (cap 1) can still
  // need it." The owner re-capped LITE at 3 and PRO at 5 (*"limit the pro UGC
  // deals to Just Five total, boosted or normal. Also for the light plan,
  // limited to three"*), so a Max→Pro or Pro→Lite move can now leave a real
  // subscriber over the cap and route them to /reconcile. MAX and ADMIN are
  // still `Infinity` and still short-circuit.
  //
  // ⛔ THAT IS THE ONLY THING A WEBHOOK-DRIVEN DOWNGRADE NEEDS, and it is why
  // no archiving happens in the Stripe handler. A webhook cannot show a screen;
  // it only writes the new plan. The over-cap state is then discovered LAZILY,
  // here, on the creator's next `/api/user/plan` fetch, and `ReconcileGate`
  // holds them on the chooser. Nothing is archived until THEY pick. Do not
  // "fix" this by archiving inside `deactivatePro` — that would take the choice
  // away from the creator and archive by an arbitrary rule.
  //
  //   · `campaignsLimit` / `campaigns.limit` below serialise to `null` through
  //     `JSON.stringify` (that is what it does with Infinity), which happens to
  //     be exactly the "unlimited" convention `/api/campaigns/limit` already
  //     uses and the campaigns UI already renders. No client ever receives the
  //     string "Infinity".
  // ⛔ THE PRE-OVERRIDE TIER, ON PURPOSE — see `storedTierPlan` above. LITE's
  // cap is 3 and MAX's is Infinity, so reading `limits.campaigns` here would
  // drag all 55 wound-down members straight into /reconcile and make them
  // archive campaigns to use the app. Nothing about that takes cost off the
  // books, and it is not reversible by the member buying a plan mid-flow.
  const campaignLimit = limits.campaigns;
  const needsReconcile =
    campaignLimit !== Infinity && campaignCount > campaignLimit;

  // Has this row's recorded paid access run out? See lib/plan-expiry.ts for
  // why the subscription id is deliberately not part of the question.
  const planExpired = needsExpiredPlanDecision({
    planExpiresAt: user.planExpiresAt,
    plan: user.plan,
    isCoachingAccount: user.isCoachingAccount,
  });

  const needsDecision = user.adminRole !== "ADMIN" && (
    needsCreatorTrialOffer(user) ||
    needsTrialDecision(
      {
        plan: user.plan,
        creatorTrialAcceptedAt: user.creatorTrialAcceptedAt,
        creatorTrialCompletedAt: user.creatorTrialCompletedAt,
        stripeSubscriptionId: user.stripeSubscriptionId,
        trialEndsAt: creatorRolloutTrialEndsAt(user) ?? user.trialEndsAt,
        trialDecisionMade: user.trialDecisionMade,
        // The trial's ONLY trigger (5 free videos). This status object is what
        // the client TrialGate reads, so passing the count here is what makes
        // "posted your 5" force the decide page.
        //
        // A live COUNT of posts that actually went out, never the tombstoned
        // `User.trialPostsUsed` column — see lib/trial-posts.ts for why.
        trialPostsPublished,
      },
      // `now` is deliberately NOT passed: `needsTrialDecision` no longer reads
      // it (owner ruling, 2026-08-15), and the local it used to come from is
      // gone with the countdown. See lib/trial-gate.ts.
    ) ||
    // V2: the free plan was retired (lib/trial-gate.ts needsFreePlanUpgrade
    // docblock). OR'd in here — NOT folded into needsTrialDecision above — so
    // a made trial decision keeps meaning what it always meant, while a
    // genuinely-FREE creator (raw `user.plan`, not the trial-adjusted
    // `plan` local below) is walled off at /pricing/decide regardless.
    // ⛳ AND NOT WHILE RIPPLE IS STILL PAYING FOR THEM. A creator mid-trial
    // STORES `FREE` and resolves to MAX — walling them at /pricing/decide on
    // video two would take away the five videos the trial exists to give. The
    // wall is for a creator whose free plan is all they have; `isTrialing` is
    // `isTrialFunded`, so it goes false the moment the fifth video lands and
    // the wall arrives then, which is exactly when it should.
    (!isTrialing &&
      needsFreePlanUpgrade({
        plan: user.plan,
        isCoachingAccount: user.isCoachingAccount,
      })) ||
    // THE RECORDED ACCESS HAS ENDED (lib/plan-expiry.ts). OR'd in as a third
    // independent wall for the same reason the free-plan one is: it asks its
    // own question ("has this row's paid access run out?") and must not weaken
    // either predicate above by being folded into them.
    //
    // ⚠️ THIS IS THE ONLY READER OF `planExpiresAt` THAT DECIDES ANYTHING.
    // Before it, the column was written by four call sites and read by two
    // PRESENTATION surfaces, so a past date walled nobody. That is why setting
    // `cancel_at` in Stripe was not, by itself, enough to wind a cohort down.
    (planExpired && !isCreatorRolloutTrialActive(user))
  );

  // ═══ WHICH WALL IS THIS? THE CREATOR CATALYST CASE ═════════════════════════
  // /pricing/decide has to name the reason it is blocking you, and for this
  // cohort both existing reasons are false to their face (see
  // COMMUNITY_FUNDING_ENDED_HEADLINE in app/trial-copy.ts). Membership of the
  // Creator Catalyst brand plus an ENDED access window is the separator.
  //
  // ⚠️ IT KEYS ON `needsDecision`, NOT ON `planExpired`, AND THAT IS LOAD-
  // BEARING. Which of the three walls actually fires for a wound-down member is
  // not stable: `syncPlanFromStripe` runs immediately before this function on
  // every GET /api/user/plan, and for a member holding a subscription id that
  // no longer resolves in Stripe (six of them do) it writes `plan: "FREE",
  // planExpiresAt: null` — moving them off the expiry wall and onto the
  // free-plan wall, which would have handed them the "Ripple no longer has a
  // free plan" sentence instead. They were never on a free plan. Asking "is
  // this member being walled at all?" is immune to that.
  //
  // ⛳ AND IT IS DATE-BOUND, so the copy cannot appear before the funding has
  // actually stopped. A member who spends their five trial videos next week is
  // still on a live comped plan and gets the trial sentence, which is true.
  //
  // ⛳ THE READ IS GATED BEHIND `needsDecision`. GET /api/user/plan is one of
  // the hottest endpoints here, so an unconditional extra round trip on it to
  // serve one wind-down cohort would be the wrong trade. Gated, it costs an
  // indexed existence check only for an account already being sent to the
  // paywall, after a date that has not yet arrived.
  //
  // ⛳ AND THE SAME QUESTION IS ASKED ONE STEP EARLIER TOO, for the ADVANCE
  // WARNING (owner: *"If they renew before the 15th they should get the warning
  // before the 15th"*). Before this, every wind-down surface fired only at
  // `planExpiresAt <= now`, so the cohort's first notice was the lockout
  // itself — and for the seven whose $0.00 subscriptions renew between Sept 7
  // and Sept 14 the notice they DID get first was a renewal receipt saying they
  // were subscribed and fine.
  //
  // `communityWindDownPending` is the pre-cutoff half and it is a strictly
  // narrower read than the post-cutoff one, on purpose:
  //   · `hasPendingPlanExpiry` (lib/plan-expiry.ts) — an end is SCHEDULED and
  //     has not arrived. Null on a healthy ongoing subscription, because every
  //     writer of the column sources it from `subscription.cancel_at`, so a
  //     member who buys their own plan on /pricing/decide stops matching
  //     immediately and is never warned about losing something they now own.
  //   · at-or-before the cutoff — which is what separates "wound down with the
  //     cohort" from "a normal subscriber who happens to have cancelled with a
  //     period end months out". Their date is written AT the constant.
  // It also inherits the ADMIN and coaching-account carve-outs from the wall,
  // so the two accounts that are never asked to buy a plan are never warned
  // about losing one either.
  // ⬅️ HOISTED (2026-09-06). This block used to compute the pending half and the
  // membership read HERE; the wind-down OVERRIDE needs the same two answers
  // before the tier is resolved, so both moved to the top of this function
  // (`windDownPending` / `catalystMember`) and the rule itself moved to
  // `communityWindDownPending` in lib/credits/effective-plan.ts, where the
  // worker can load it. The gating is unchanged: the pure date+expiry half is
  // free, and the membership query is still reached only by an account that
  // either carries a scheduled end or is already at the paywall.
  //
  // ⛳ ONE membership read serves both states. The post-cutoff branch asks for
  // it only when the pre-cutoff branch did not already answer.
  const communityWindDownMember = !user.creatorTrialAcceptedAt && (windDownPending
    ? catalystMember
    : needsDecision &&
      Date.now() >= COMMUNITY_FUNDING_ENDS_AT.getTime() &&
      (await hasCatalystMembership(userId)));

  const communityFunded = communityWindDownMember && !windDownPending;

  /**
   * The cutoff, as an ISO string, for a cohort member who has NOT reached it
   * yet. Non-null is the whole advance-warning signal: the shell banner
   * (components/CommunityFundingBanner.tsx) mounts on it and /pricing/decide
   * switches to the future-tense copy on it.
   *
   * ⚠️ IT IS NEVER NON-NULL AT THE SAME TIME AS `communityFunded`, and it never
   * walls anybody. `needsDecision` is untouched by this block — reaching
   * /pricing/decide early is voluntary, being sent there is what happens at the
   * cutoff.
   */
  const communityFundingEndsAt = windDownPending && communityWindDownMember
    ? COMMUNITY_FUNDING_ENDS_AT.toISOString()
    : null;

  // ⚠️ NEW 2026-08-14 — THE SINGLE SOURCE OF TRUTH FOR CLIENT-SIDE PRO/MAX
  // FEATURE GATES. `isPro`/`isMax` below are TIER-membership booleans and
  // stay `true` for an active trial on purpose (they drive things the trial
  // legitimately gets — the credit-metered display, `editingAvailable`, the
  // trial countdown UI). They are NOT "may this account use the PRO/MAX
  // FEATURE set" (Drive batch import, the inspiration/research agent, AI
  // Video Feedback, Discord/Slack auto-feedback) — a trial-funded account
  // resolves to MAX but is NOT entitled to those (owner, 2026-08-14: the
  // trial is 5 videos with auto-posting/auto-warmup/auto-editing, not the
  // full feature set).
  //
  // Every client surface that decides whether to SHOW or ENABLE one of those
  // four features MUST read THIS field, not re-derive `isPro || trial.isTrialing`
  // itself — that re-derivation is exactly how the client and server drifted
  // apart in the first place (a trial-funded user saw an active control that
  // the server's `isProTierFeatureEligible` (lib/plan-entitlement.ts) then
  // refused). Same predicate the server route guards use, computed once here.
  const entitlementUser = {
    plan: user.plan,
    creatorTrialAcceptedAt: user.creatorTrialAcceptedAt,
    creatorTrialCompletedAt: user.creatorTrialCompletedAt,
    trialEndsAt: user.trialEndsAt,
    stripeSubscriptionId: user.stripeSubscriptionId,
    trialDecisionMade: user.trialDecisionMade,
  };
  const proFeaturesAvailable = isProTierFeatureEligible(entitlementUser);

  // ⚠️ NEW 2026-08-15 — AND IT IS THE FIELD ALMOST EVERY CLIENT GATE NOW WANTS.
  // `proFeaturesAvailable` above narrowed to what is genuinely PRO+: the VA
  // seats. The SOFTWARE feature set — inspiration library + scraper, research
  // agent, AI Video Feedback, Drive batch import, Discord/Slack auto-feedback,
  // daily view refreshes — is available on every SOLD tier including LITE
  // (owner, 2026-08-15: "give LITE everything except boosted"), so a client
  // surface gating one of THOSE must read this field or it will grey a control
  // out for a paying LITE creator whom the server would happily serve.
  //
  // It keeps the trial exclusion byte-for-byte: `isSoftwareFeatureEligible`
  // refuses a trial-funded account exactly as `isProTierFeatureEligible` does,
  // so the two fields differ on exactly one cohort — a paying LITE subscriber.
  const softwareFeaturesAvailable = isSoftwareFeatureEligible(entitlementUser);

  // ⚠️ NEW 2026-08-31 — THE RIPPLE RESEARCH AGENT'S OWN FIELD, because it is
  // now the one software feature that stops at MAX (owner: PRO gets the
  // inspiration page but not the ripple agent). A client surface that decides
  // whether to open the RESEARCH composer must read THIS, not
  // `softwareFeaturesAvailable` (which admits LITE and PRO to the library) and
  // not `proFeaturesAvailable` (which admits PRO). Same predicate the
  // `requireResearchAgentUser` route guard uses, computed once here.
  const researchAgentAvailable = isResearchAgentEligible(entitlementUser);

  // ⚠️ NEW 2026-09-03 — THE INSPIRATION LIBRARY'S OWN FIELD. The library left
  // the software set today (owner: *"limit the inspiration page to pro and max
  // plan no lite"*), so it is no longer answerable by
  // `softwareFeaturesAvailable` — that field still admits LITE and must, for
  // the five OTHER features in the set. Any client surface that renders
  // inspiration content reads THIS.
  //
  // The three booleans now form a strict ladder on the same account:
  //   softwareFeaturesAvailable  LITE / PRO / MAX / ADMIN / trial
  //   inspirationAvailable              PRO / MAX / ADMIN / trial
  //   researchAgentAvailable                  MAX / ADMIN / trial
  // Reading the wrong rung is the drift this file keeps paying for; each one
  // is the exact predicate its matching route guard enforces.
  // ⛳ 2026-09-30: through `hasInspirationAccess`, the same rule the route
  // guard runs, so a LITE UGM student is admitted by both or by neither.
  const inspirationAvailable = await hasInspirationAccess(
    userId,
    effectivePlan(entitlementUser),
  );

  const creditMetered = isCreditMeteredUser({ ...user, plan });

  // Best-effort, one-time "you have free boosted campaign slots" nudge — see
  // lib/plan/boosted-slot-picker.ts for the three trigger cases (legacy
  // upgrade, legacy trial grant, new trial signup) this single call covers.
  // Never throws; a hiccup here must not break plan status.
  //
  // ⚠️ `!isTrialFunded(...)`, NOT `creditMetered`, SINCE 2026-08-31 — the two
  // used to be the same value and are not any more. This argument feeds
  // `boostedCampaignEntitlement`'s TRIAL CAP, so passing `creditMetered` (now
  // true for a trialing MAX) would tell a trialing creator they have THREE
  // free boosted slots when the trial includes one.
  await offerBoostedSlotPickerIfNewlyEntitled(
    userId,
    plan,
    !isTrialFunded({ ...user, plan }),
  );

  return {
    plan,
    storedPlan: user.plan,
    planExpiresAt: user.planExpiresAt,
    isPro,
    isMax,
    proFeaturesAvailable,
    softwareFeaturesAvailable,
    inspirationAvailable,
    researchAgentAvailable,
    isVaManaged,
    isAdmin,
    // THE gate the UI must read to decide credit-balance vs. legacy daily-quota
    // display (Hyper Credits, lib/credits/plans.ts) — PRO/MAX only. Computed
    // here, from the SAME effective `plan` every other field on this object
    // derives from, so the client never re-derives (and risks drifting from)
    // the rule.
    //
    // ⚠️ `isCreditMeteredUser`, NOT `isCreditMeteredPlan` (2026-08-13). A
    // TRIALING creator resolves to MAX — a metered tier — and is nonetheless
    // outside the credit system. This single field is what every credit surface
    // in the app keys off (the create page's balance card, the composer's cost
    // line, the editing panel), so getting it right here is what makes a
    // trialing account credit-INVISIBLE everywhere at once rather than in five
    // separately-remembered places.
    creditMetered,
    // Never charged, so never metered: the legacy ADMIN plan, and a FULL admin
    // (adminRole ADMIN, who resolves to MAX — the debit's check 0a waives
    // them, lib/credits/plans.ts `isCreditExemptUser`). Surfaced separately
    // from `creditMetered` so the create page can mount the credit card for
    // an admin without ever treating them as metered. Scoped admins and
    // REVIEWERs are charged, so they are not unlimited.
    creditUnlimited: plan === "ADMIN" || isCreditExemptUser(user),
    /**
     * Is the editing UI PRESENT in this creator's flow? The composer omits its
     * `assets` step entirely when false (owner, 2026-08-08: LITE's flow must
     * "not include the auto editing part") and the planner slideout omits its
     * editing section.
     *
     * ⚠️ THIS IS NOT `isEditRequestEligiblePlan`, AND THE DIFFERENCE IS THE
     * WHOLE POINT. Eligibility is false for LITE **and** for FREE / a lapsed
     * trial; presence is false for LITE ONLY. A lapsed trial HAD editing
     * yesterday and needs the refusal panel that explains what happened —
     * deleting the surface for them would make a feature they were using vanish
     * with no explanation. Read lib/editor/editing-surface.ts.
     *
     * ⚠️ NOT `creditMetered` either. They differ on ADMIN, which has editing
     * (the owner uses the marketplace he runs) but is never charged.
     *
     * ⚠️ PRESENTATION, NEVER ENFORCEMENT. `POST /api/editing/requests` re-checks
     * the effective plan on every submit; `true` here never grants anything.
     */
    // ⛳ `storedTierPlan`, NOT `plan` — THE ONE SURFACE THE CREATOR CATALYST
    // WIND-DOWN DELIBERATELY DOES NOT TOUCH. Hiding the composer's `assets`
    // step would make a feature this cohort used yesterday disappear with no
    // explanation. The shape the code already prescribes for exactly this
    // situation is the LAPSED-TRIAL one: keep the surface PRESENT, and let
    // `isEditRequestEligiblePlan` (lib/editor/requests.ts) answer the submit
    // with its 403 + upsell. See the presence-vs-eligibility split above and
    // lib/editor/editing-surface.ts.
    editingAvailable: !isEditingSurfaceHiddenForPlan(storedTierPlan),
    trialUser,
    trialDecisionMade: user.trialDecisionMade,
    needsDecision,
    creatorTrialOfferAvailable: user.adminRole !== "ADMIN" && needsCreatorTrialOffer(user),
    /**
     * Does this account hold a REAL (`sub_…`) Stripe subscription right now?
     *
     * Added 2026-08-31 for /pricing/decide, which has to tell a live
     * subscriber that stepping down produces a CREDIT and not a refund
     * (EXISTING_SUBSCRIBER_CREDIT_NOTE, app/trial-copy.ts) before they click.
     * Nothing on this payload answered that: `isPro`/`plan` are the EFFECTIVE
     * tier and are true for a comped or trialing account too.
     *
     * ⚠️ PRESENTATION ONLY. The server re-reads the subscription from Stripe
     * on every change (lib/stripe/live-plan-change.ts); this never grants or
     * refuses anything.
     *
     * ⚠️ `isRealStripeSubscriptionId`, not truthiness — `admin-override` and
     * `dual-account-max` are sentinels, not subscriptions, and telling one of
     * those accounts about a proration credit would be false.
     */
    hasLiveSubscription: isRealStripeSubscriptionId(user.stripeSubscriptionId),
    // TRUE only for a Creator Catalyst member whose comped access has ended.
    // /pricing/decide reads it to pick the honest headline. Deleted with
    // COMMUNITY_FUNDED_BRAND_ID (lib/plan-expiry.ts).
    communityFunded,
    // ISO cutoff for a Creator Catalyst member who has not reached it yet, and
    // null for everybody else. The ADVANCE warning; never a wall.
    communityFundingEndsAt,
    // Forced downgrade reconcile gate (campaigns over the new cap). The client
    // ReconcileGate blocks the app and routes to /reconcile when this is true.
    needsReconcile,
    limits,
    trial: {
      isTrialing,
      // ⚠️ GUARDED ON THE SUBSCRIPTION, NOT ON `!isPro`. The old guard existed to
      // stop a paying account being told its trial expired, and `!isPro` did that
      // only because a spent trial ALSO resolved to FREE via the date. It no
      // longer does: `effectivePlan` above is given no post count (its user shape
      // cannot carry one), so a creator who has posted all 5 mid-window still
      // resolves to MAX here and `!isPro` would suppress the very banner they
      // need. Somebody with a subscription is the actual cohort to exclude.
      //
      // ⚠️ BOTH BOUNDS, AT THE v2/catchup ← main MERGE (2026-08-31). This field
      // read `trialBudgetSpent` alone on `v2/catchup` and `trialEndsAt <= now`
      // alone on `main`; each side therefore told half the expired population
      // its trial was still running. It is `isTrialOver` now — the SAME single
      // authority `needsTrialDecision` above uses — so the banner and the wall
      // can never disagree about whether the trial ended.
      trialExpired:
        hasTrial &&
        !user.creatorTrialCompletedAt &&
        (!user.stripeSubscriptionId || Boolean(user.creatorTrialAcceptedAt)) &&
        isTrialOver({ ...user, trialPostsPublished }),
      trialEndsAt: creatorRolloutTrialEndsAt(user) ?? user.trialEndsAt,
      // ⛔ THE FIVE TRIAL POST NUMBERS ARE GONE (2026-08-31): `trialPostsUsed`,
      // `trialPostsLimit`, `postsUsed`, `postsLimit`, `postsRemaining`. They
      // were five names for ONE dead number. The sidebar row that rendered them
      // ("N of your 5 free videos left") was replaced by the day countdown when
      // the trial narrowed to the clock (`isTrialOver`, lib/trial-gate.ts), and
      // a `grep` across app/, components/, lib/, e2e/ and the harnesses found
      // no remaining reader — the admin roster counts its own via
      // `countTrialPostsPublished` on `GET /api/admin`.
      //
      // Deleting them is what let `countTrialPostsInFlight` go (see its
      // tombstone above): a `scheduledPost.count` on every plan fetch for every
      // trial account, feeding numbers nothing rendered. Fields REMOVED rather
      // than zeroed — a counter that always reads 0 is an invitation to render
      // "0 of 5 left", which is the exact wrong sentence for a live trial.
      //
      // ⚠️ {@link TRIAL_FREE_POSTS} IS UNTOUCHED. It is the SIZE of the credit
      // grant, still true, and still rendered by the FAQ, the help bot, the
      // admin roster and the landing card.
      campaignsUsed: user.trialCampaignsUsed,
      campaignsLimit: limits.campaigns,
      // ═══ THE TRIAL'S CREDITS, ON THE PAYLOAD THE RAIL ALREADY FETCHES ═════
      // Owner, 2026-08-31, on the sidebar trial widget: *"It should be a
      // credits bar not like a videos left bar."* The trial is funded with
      // `TRIAL_CREDIT_GRANT` (27.5, derived from the rate table), and the rail
      // was showing only the post budget.
      //
      // ⚠️ IT COMES FROM `getCreditBalance`, NOT FROM A CONSTANT. Rendering
      // 27.5 in the client would go stale the next time a rate version lands,
      // and it would keep reading 27.5 after the creator had spent some.
      //
      // ⚠️ WHY NOT `/api/credits/balance`, WHICH THE OTHER TWO CREDIT WIDGETS
      // USE. That endpoint answers `{ metered: false }` for a trial-funded
      // account on purpose (`isCreditMeteredUser`, owner 2026-08-13: *"honestly
      // just dont even do credits for the trial"*), so it cannot show a trial
      // its own balance without changing what "metered" means on a money path.
      // The rail already fetches THIS payload, so the number rides along on a
      // request that was happening anyway and no metering rule moves.
      //
      // ⚠️ TRIAL ACCOUNTS ONLY — one extra read for the trial cohort, `null`
      // for everybody else, so no other consumer pays for it and no non-trial
      // client can render it.
      creditsRemaining: trialCreditsRemaining,
    },
    posts: {
      today: postsToday,
      limit: limits.postsPerDay,
    },
    uploads: {
      today: postsToday,
      limit: limits.postsPerDay,
    },
    campaigns: {
      used: campaignCount,
      limit: limits.campaigns,
    },
  };
}

/**
 * Plan status returned to the frontend while a community/brand LEADER is doing a
 * read-only "View as" of a creator. A leader viewing-as should see EVERY page
 * exactly as the creator would — including Pro/Max-gated surfaces (Research
 * Desk, Tools, the research console). The client plan gates (`InspirationCreatorsPage`,
 * `Sidebar`) key off `isPro` / `isMax` / `trial.isTrialing` from `/api/user/plan`,
 * so the simplest, broadest fix is to make that endpoint resolve to FULL access
 * whenever a valid live impersonation is in effect — unlocking all gated creator
 * pages in one place rather than patching each gate.
 *
 * This is a VIEW-only grant: the middleware non-GET block guarantees a leader
 * can never mutate while impersonating, and the leader is already a paying
 * community/brand owner, so widening their read view to MAX is safe. We do NOT
 * touch the impersonated creator's real DB plan — this is a synthetic, in-memory
 * status purely for rendering. Shape mirrors `getPlanStatus` so every consumer
 * (the Pro gate, the Sidebar nav filter) works unchanged.
 *
 * Returns MAX-level access (the broadest tier) so even Max-only features render.
 * No DB read is needed — the access decision is the same for any creator.
 */
export function impersonationViewPlanStatus() {
  const plan: Plan = "MAX";
  const limits = PLAN_LIMITS[plan];
  return {
    plan,
    storedPlan: plan,
    planExpiresAt: null,
    isPro: true,
    isMax: true,
    // A leader "viewing as" is a paying community/brand owner viewing a
    // read-only MAX-level render — never trial-funded, so it gets every
    // PRO/MAX feature exactly like the real MAX branch of
    // isProTierFeatureEligible would for a genuinely paying account.
    proFeaturesAvailable: true,
    // Same reasoning, and `true` for the same reason: a MAX-level render that
    // is not trial-funded passes `isSoftwareFeatureEligible` too. Present so a
    // client gate that reads the SOFTWARE field (most of them, since
    // 2026-08-15) does not silently see `undefined` and grey itself out inside
    // a view-as session.
    softwareFeaturesAvailable: true,
    // A MAX-level render has the inspiration library (2026-09-03), so a leader
    // viewing-as sees the library the creator would. Same reasoning as above.
    inspirationAvailable: true,
    // A MAX-level render has the research agent, so a leader viewing-as sees
    // the same agent the creator would. Same reasoning as the fields above.
    researchAgentAvailable: true,
    // MAX is credit-metered (lib/credits/plans.ts) — kept consistent with the
    // real getPlanStatus field rather than hand-picking `true`, so a future
    // change to which plans meter credits can't silently diverge here.
    creditMetered: isCreditMeteredPlan(plan),
    // Always false here, and not derived from `plan`: this view is pinned to
    // MAX, so an ADMIN check would be statically dead. A leader viewing as a
    // creator is rendering the CREATOR's world — showing "unlimited credits"
    // because the viewer happens to be an admin would misrepresent the account
    // being looked at.
    creditUnlimited: false,
    // MAX has editing, so a leader viewing-as sees the creator's editing step
    // and section exactly as the creator would. Derived from the same predicate
    // rather than hand-written `true`, for the same reason `creditMetered` is.
    editingAvailable: !isEditingSurfaceHiddenForPlan(plan),
    // A leader "viewing as" a creator is never themselves on the VA fulfilment
    // roster — the view is read-only (middleware blocks non-GET), so failing
    // closed to the unmanaged rendering path (e.g. hiding the Drive READY-folder
    // field) is correct. Explicit `false` rather than omitted: an absent field
    // here reads as `undefined`, which happens to coerce the same way today, but
    // a future strict consumer (`data.isVaManaged === true` instead of a
    // truthy-check) would silently misbehave on an omitted key.
    isVaManaged: false,
    isAdmin: false,
    // Not a real trial — a leader viewing-as is not on a creator trial. Leaving
    // these false avoids the Sidebar rendering trial countdown CTAs over the
    // creator's app while impersonating.
    trialUser: false,
    trialDecisionMade: true,
    needsDecision: false,
    // Shape parity with getPlanStatus. An impersonation view is never walled,
    // so it is never a wind-down cohort either.
    communityFunded: false,
    // Shape parity. An impersonation view is never warned either.
    communityFundingEndsAt: null,
    // A read-only impersonation view (MAX, unlimited-ish) is never reconcile-gated.
    needsReconcile: false,
    // Signals to consumers that this status is a read-only impersonation grant,
    // not the leader's (or creator's) real billing plan. Optional for existing
    // consumers; lets new ones branch if needed.
    impersonating: true as const,
    limits,
    trial: {
      isTrialing: false,
      trialExpired: false,
      trialEndsAt: null,
      // Shape parity with getPlanStatus above, which no longer carries the
      // five trial post numbers either — see the note there.
      campaignsUsed: 0,
      campaignsLimit: limits.campaigns,
      // Shape parity with the real payload above: an impersonation view is not
      // on a trial, so there is no trial balance to show.
      creditsRemaining: null,
    },
    posts: {
      today: 0,
      limit: limits.postsPerDay,
    },
    uploads: {
      today: 0,
      limit: limits.postsPerDay,
    },
    campaigns: {
      used: 0,
      limit: limits.campaigns,
    },
  };
}
