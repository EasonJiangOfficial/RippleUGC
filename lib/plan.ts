/**
 * Plan enforcement helpers.
 * Call these in API routes before creating posts, campaigns, uploads, or
 * paid-tier features.
 *
 * ORG-STAFF PARITY (#179): Editor/VA team seats are authorized by
 * `BrandTeamMember` rows (see lib/editor/session.ts, lib/va/session.ts) —
 * never by creator plan tier. Coaching accounts provisioned for staff
 * (`User.isCoachingAccount`) stay on FREE with no trial gate; their org role
 * grants workspace access independently of creator plan tiers.
 */
import type { PrismaClient } from "@prisma/client";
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
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { planForPriceId, stripe } from "@/lib/stripe";
import {
  countTrialPostsPublished,
  isTrialFunded,
  needsTrialDecision,
  TRIAL_FREE_POSTS,
  TRIAL_POSTS_SELECT,
  type TrialCountedPost,
} from "@/lib/trial-gate";

export type Plan = "FREE" | "PRO" | "MAX" | "ADMIN";

/**
 * Sentinel `stripeSubscriptionId` written by the admin PATCH route when an
 * operator manually grants PRO/MAX/ADMIN with no real Stripe subscription.
 * It is non-null (so trial-gate / downgrade logic treats the user as
 * "subscribed") but is NOT a real `sub_` id, so `syncPlanFromStripe` skips
 * it — there is no Stripe subscription to reconcile against and a sync must
 * never clobber an operator's manual grant back to FREE.
 */
export const ADMIN_OVERRIDE_SUBSCRIPTION_ID = "admin-override";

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
export const DUAL_ACCOUNT_SUBSCRIPTION_ID = "dual-account-max";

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
  warmupsPerDay: Infinity,
};

export const PLAN_LIMITS = {
  FREE: MARKETED_PLAN_LIMITS.free,
  PRO: MARKETED_PLAN_LIMITS.pro,
  MAX: MARKETED_PLAN_LIMITS.max,
  ADMIN: ADMIN_LIMIT,
} as const satisfies Record<Plan, PlanLimit>;

/**
 * Is this account's trial still running?
 *
 * ⚠️ NO CLOCK. This used to be `trialEndsAt.getTime() > Date.now()` — a pure
 * date comparison, and the last place in `lib/plan.ts` where a DAY ended a
 * trial. Owner ruling 2026-08-15: the trial is FIVE POSTED VIDEOS. So the two
 * inputs are the MARKER (`trialEndsAt` set at all — see lib/trial-gate.ts) and
 * the BUDGET (fewer than `TRIAL_FREE_POSTS` settled posts). See
 * `TRIAL_COUNTED_POST_STATUSES` for what "posted" means; a FAILED publish is
 * deliberately not one.
 */
function isTrialActive(user: EffectivePlanUser): boolean {
  // ⚠️ A MADE DECISION ENDS THE TRIAL, AND THIS CHECK IS LOAD-BEARING NOW IN A
  // WAY IT WAS NOT BEFORE. Under the old clock a decided user's trial also
  // stopped on its own when the date passed. `trialEndsAt` is now a marker that
  // never passes, so without this a creator who picked Free (or Pro) would be
  // handed MAX forever — `POST /api/pricing/decision/free` leaves `trialEndsAt`
  // set on purpose. Once the decision is made, the STORED plan is the truth.
  if (user.trialDecisionMade) return false;
  // Otherwise: marker set, no subscription, not ADMIN, budget left. That is
  // exactly `isTrialFunded` — the same predicate, so the tier a trial grants
  // and the money Ripple is spending on it can never disagree.
  return isTrialFunded(user);
}

/**
 * The fields `effectivePlan` needs to resolve a user's REAL access tier. The
 * subscription + decision fields are required so a spent trial can't keep MAX
 * (see effectivePlan). Always `select: EFFECTIVE_PLAN_SELECT` so no call site
 * silently omits one — an omitted `stripeSubscriptionId` would read as "no sub"
 * and could wrongly downgrade a PAYING user.
 */
export interface EffectivePlanUser {
  plan: Plan;
  /** MARKER that a trial exists. NEVER compared to `now`. See lib/trial-gate.ts. */
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
  /**
   * The trial window's start. Optional so hand-built shapes (tests, the worker's
   * inline plan re-check) stay valid; absent means "count the whole lifetime",
   * which is what a fresh signup — the only cohort with a null marker — wants.
   */
  creatorTrialGrantedAt?: Date | null;
  /**
   * The at-most-five settled posts from {@link TRIAL_POSTS_SELECT}. Named for
   * the Prisma relation so a row selected with `EFFECTIVE_PLAN_SELECT` is
   * accepted verbatim — the ~30 call sites cast with `as EffectivePlanUser`,
   * and a renamed field would have silently read as absent at every one.
   *
   * Optional so hand-built shapes stay valid; absent reads as "no posts yet",
   * i.e. the trial has budget. That is the permissive direction on purpose —
   * see the note on `TrialGateUser.trialPostsPublished`. `canCreatePost`
   * re-reads the budget at the one place a sixth post is attempted, so a caller
   * that omits this cannot hand out a free sixth video.
   */
  scheduledPosts?: readonly TrialCountedPost[] | null;
}

export const EFFECTIVE_PLAN_SELECT = {
  plan: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
  // The trial budget rides along INSIDE the plan select, because `effectivePlan`
  // is pure + synchronous and is called from ~30 places; making the budget a
  // second `await` would have been ~30 extra round trips. Bounded to 5 rows —
  // see TRIAL_POSTS_SELECT for why five is exact and not an approximation.
  creatorTrialGrantedAt: true,
  scheduledPosts: TRIAL_POSTS_SELECT,
} as const;

export function effectivePlan(user: EffectivePlanUser): Plan {
  // ADMIN is an operator-granted tier, never trial-downgraded — pass it through.
  if (user.plan === "ADMIN") return user.plan;
  // Registration sets plan="MAX" and it is NEVER auto-downgraded, so without
  // this an expired trial would fall through to `user.plan` (= "MAX") and keep
  // free MAX access everywhere (every gate keys off effectivePlan). A user who
  // owes a trial decision (five posts spent, not decided, no real paid sub) is
  // defaulted to FREE; paying restores MAX (Stripe `activatePro` writes the
  // plan + sets trialDecisionMade). Trials with budget left resolve to MAX below.
  if (needsTrialDecision(user)) return "FREE";
  return isTrialActive(user) ? "MAX" : user.plan;
}

/**
 * The tiers that unlock a marketed MAX-level feature. ADMIN counts as allowed
 * (unlimited operator tier). Single source of truth for the
 * "MAX or better" membership test used by session-based (requireMaxUser) and
 * sessionless (e.g. the shared-feedback poster) gates alike, so the set can
 * never drift between call sites.
 */
export const MAX_TIER_PLANS: readonly Plan[] = ["MAX", "ADMIN"];

/** True when an already-resolved effective plan may use a MAX-tier feature. */
export function isMaxTierPlan(plan: Plan): boolean {
  return MAX_TIER_PLANS.includes(plan);
}

/**
 * The tiers that unlock a marketed PRO-level (Pro or better) feature — the exact
 * set `requireProUser` enforces. Single source of truth so any SESSIONLESS gate
 * (e.g. the drive-watch worker poller, which re-checks the folder OWNER'S plan
 * every tick) tests membership against the same list the creation-time route
 * guard uses, and the two can never drift out of sync.
 */
export const PRO_TIER_PLANS: readonly Plan[] = ["PRO", "MAX", "ADMIN"];

/** True when an already-resolved effective plan may use a Pro-tier feature. */
export function isProTierPlan(plan: Plan): boolean {
  return PRO_TIER_PLANS.includes(plan);
}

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

export async function countWarmupSessionsCreatedToday(
  userId: string,
): Promise<number> {
  const { start, end } = todayWindow();
  return prisma.engagementSession.count({
    where: {
      createdAt: { gte: start, lt: end },
      sessionType: { in: ["pre-post", "post-post"] },
      connectedAccount: { userId },
    },
  });
}

export async function canCreatePost(userId: string): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectivePlan(user as EffectivePlanUser);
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
 * How many more posts this creator may create today, or `null` when the plan is
 * uncapped (MAX-tier `postsPerDay` is `Infinity`).
 *
 * ⛳ THE SAME ARITHMETIC AS `canCreatePost`, EXPOSED AS A NUMBER RATHER THAN A
 * VERDICT — never a second rule. `canCreatePost` answers "may I create ONE
 * more?" and is enforced one row at a time; a BATCH has to be quoted against the
 * remaining allowance BEFORE the first row is minted, or a creator with three
 * left who submits ten succeeds three times and is refused seven, having already
 * committed three posts they cannot undo in one press. See
 * lib/planner/batch-handoff.ts.
 *
 * ⚠️ IT COUNTS WHAT `canCreatePost` COUNTS, WHICH IS ROWS WITH A VIDEO.
 * `countPostsCreatedToday` filters `videoId: { not: null }`, so a clips-only
 * planner row (a draft, or a batch group headed for an editor) costs ZERO here.
 * That is the existing, documented rule — see `POST /api/posts/draft` — and this
 * function deliberately does not invent a different one.
 *
 * An unknown user reads as 0 remaining, matching `canCreatePost`'s refusal.
 */
export async function remainingPostsToday(
  userId: string,
): Promise<number | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) return 0;

  // `?.` and the `Infinity` fallback are not paranoia about the Prisma enum;
  // they are about WHAT THIS FUNCTION IS. It quotes a number, it does not
  // enforce one: `canCreatePost` is still the gate every row passes through,
  // and it is untouched. So an unreadable plan must read as "no quote to make"
  // (null, i.e. uncapped) rather than throw inside a GET that is otherwise
  // about an editor roster, or invent a refusal the real gate would not make.
  const limit =
    PLAN_LIMITS[effectivePlan(user as EffectivePlanUser)]?.postsPerDay ??
    Infinity;
  if (limit === Infinity) return null;

  return Math.max(0, limit - (await countPostsCreatedToday(userId)));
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
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectivePlan(user as EffectivePlanUser);
  const limit = PLAN_LIMITS[plan].campaigns;
  if (limit === Infinity) return { allowed: true };

  // Only the creator's OWN active campaigns count toward the plan cap. Archived
  // campaigns are a soft, reversible state (see lib/campaign-archive.ts) and
  // JOINED brand/community program replicas (masterCampaignId set) are not the
  // creator's own campaigns — neither may block creating a new one (owner bug
  // 2026-07-02: joining open programs must never eat the campaign quota).
  const campaignCount = await db.campaign.count({
    where: { userId, archivedAt: null, masterCampaignId: null },
  });
  if (campaignCount >= limit) {
    return {
      allowed: false,
      reason: `UGC Deal limit reached (${formatLimit(limit)} max). Delete a UGC deal to create a new one.`,
    };
  }

  return { allowed: true };
}

export async function canCreateWarmupSession(
  userId: string,
): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectivePlan(user as EffectivePlanUser);
  const limit = PLAN_LIMITS[plan].warmupsPerDay;
  if (limit === Infinity) return { allowed: true };
  if (limit <= 0) {
    return {
      allowed: false,
      reason: "Auto warmup is available on Pro and Max plans.",
    };
  }

  const warmupsToday = await countWarmupSessionsCreatedToday(userId);
  if (warmupsToday >= limit) {
    return {
      allowed: false,
      reason: `Daily auto warmup limit reached (${warmupsToday}/${limit}). Try again tomorrow.`,
    };
  }

  return { allowed: true };
}

/** Legacy no-op: post limits are counted from ScheduledPost.createdAt. */
export async function incrementPostUsage(_userId: string): Promise<void> {}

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
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) return { used: 0, limit: 0 };

  const plan = effectivePlan(user as EffectivePlanUser);
  const rawLimit = PLAN_LIMITS[plan].campaigns;
  // Count only the creator's OWN active campaigns — archived ones and joined
  // brand/community program replicas (masterCampaignId set) don't consume a
  // slot toward the personal cap.
  const used = await prisma.campaign.count({
    where: { userId, archivedAt: null, masterCampaignId: null },
  });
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

export type SyncPlanResult = { success: true } | { success: false; error: string };

/**
 * Syncs the user's plan from Stripe if they have a real subscription. Handles
 * missed webhooks and maps Stripe price IDs to PRO vs MAX.
 *
 * Concurrency (optimistic lock — no schema migration): we capture the user's
 * `stripeSubscriptionId` at read time (`expectedSubId`) and gate every write
 * on `WHERE stripeSubscriptionId = expectedSubId`. If a concurrent webhook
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
  // A FREE user with NO Stripe customer record has genuinely nothing to sync.
  // But a FREE user WITH a stripeCustomerId may have a real active subscription
  // we missed (dropped/delayed checkout webhook) — fall through to the active-sub
  // lookup so the IS-NULL-guarded write below can heal them to PRO/MAX instead of
  // stranding a paying user on FREE with no retry path. (Codex review HIGH.)
  if (user.plan === "FREE" && !user.stripeSubscriptionId && !user.stripeCustomerId)
    return { success: true };
  if ((user.plan === "PRO" || user.plan === "MAX") && !user.stripeSubscriptionId)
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

      const { count } = await prisma.user.updateMany({
        where: {
          id: userId,
          stripeSubscriptionId: expectedSubId,
          plan: expectedPlan,
        },
        data: {
          plan,
          stripeSubscriptionId: activeSub.id,
          stripePriceId: priceId,
          planExpiresAt,
        },
      });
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
    } else if (user.plan === "PRO" || user.plan === "MAX") {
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
        const { count } = await prisma.user.updateMany({
          where: { id: userId, stripeSubscriptionId: expectedSubId },
          data: {
            plan,
            stripeSubscriptionId: trialingSub.id,
            stripePriceId: priceId,
            planExpiresAt,
          },
        });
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

      const { count } = await prisma.user.updateMany({
        where: { id: userId, stripeSubscriptionId: expectedSubId },
        data: {
          plan: "FREE",
          stripeSubscriptionId: null,
          stripePriceId: null,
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
      // Downgrade to FREE disables auto-warmup on every connected account
      // (a Pro/Max-only feature). OWNER DECISION: this is intentionally NOT
      // mirrored on re-activation — auto-warmup is opt-in, so a later upgrade
      // (activatePro in the webhook, or a heal sync above) leaves autoWarmup
      // as-is and the user re-enables it per account. Auto-restoring would
      // silently resume warmup on accounts the user may have deliberately
      // turned off. See the test pinning this behavior.
      await prisma.connectedAccount.updateMany({
        where: { userId },
        data: { autoWarmup: false },
      });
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
 */
export async function cancelStripeSubscription(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { stripeCustomerId: true, stripeSubscriptionId: true },
  });
  if (!user) return;

  try {
    if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
      await stripe.subscriptions.cancel(user.stripeSubscriptionId, {
        prorate: false,
      });
    } else if (user.stripeCustomerId) {
      const subs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "active",
        limit: 10,
      });
      await Promise.all(
        subs.data.map((sub) =>
          stripe.subscriptions.cancel(sub.id, { prorate: false }),
        ),
      );
    }
  } catch (err) {
    console.error("[cancelStripeSubscription] Failed:", err);
  }
}

async function requirePlanAccess(
  allowedPlans: readonly Plan[],
  featureName: string,
): Promise<{ userId: string | null; error: NextResponse | null }> {
  const { userId, error } = await requireSession();
  if (error) return { userId: null, error };

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) {
    return {
      userId: null,
      error: NextResponse.json({ error: "User not found" }, { status: 404 }),
    };
  }

  const plan = effectivePlan(user as EffectivePlanUser);
  if (!allowedPlans.includes(plan)) {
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

export async function requireMaxUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  return requirePlanAccess(["MAX", "ADMIN"], "Max");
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
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) {
    redirect("/login");
    return;
  }
  const plan = effectivePlan(user as EffectivePlanUser);
  if (!allowedPlans.includes(plan)) redirect("/billing");
}

export async function redirectIfNotPro(): Promise<void> {
  await redirectIfMissingAccess(["PRO", "MAX", "ADMIN"]);
}

export async function redirectIfNotMax(): Promise<void> {
  await redirectIfMissingAccess(["MAX", "ADMIN"]);
}

/** Returns the user's current plan status — used by the frontend. */
export async function getPlanStatus(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...EFFECTIVE_PLAN_SELECT,
      planExpiresAt: true,
      trialCampaignsUsed: true,
    },
  });
  if (!user) return null;

  const now = Date.now();
  // ⚠️ NO CLOCK — owner ruling 2026-08-15. `trialEndsAt` is only the MARKER
  // that this account HAS a trial; the trial ENDS on the post budget. What used
  // to be "days remaining until trialEndsAt" is now "videos remaining out of
  // TRIAL_FREE_POSTS", and `daysLeft` is GONE from this payload rather than
  // shipped as a permanent zero for a surface to render.
  const trialPostsUsed = countTrialPostsPublished(user);
  const hasTrialMarker = user.trialEndsAt !== null;
  // `isTrialFunded`, not a bare marker test: a PAYING subscriber with a stale
  // marker must never light up the trial rail in the sidebar.
  const isTrialing = isTrialFunded(user);
  const trialExpired = hasTrialMarker && trialPostsUsed >= TRIAL_FREE_POSTS;

  const dbPlan = user.plan as Plan;
  const plan = effectivePlan(user as EffectivePlanUser);
  const isAdmin = plan === "ADMIN";
  const isPro = plan === "PRO" || plan === "MAX" || isAdmin;
  const isMax = plan === "MAX" || isAdmin;
  const trialUser = isTrialing && !user.stripeSubscriptionId;
  const limits = PLAN_LIMITS[plan];
  const postsToday = await countPostsCreatedToday(userId);
  // Self-heal joined programs the old downgrade bug wrongly archived, BEFORE we
  // compute needsReconcile — otherwise they'd stay archived with no reactivate
  // path. Best-effort; dynamic import avoids the plan<->campaign-archive cycle.
  try {
    const { healMisarchivedJoinedCampaigns } = await import(
      "@/lib/campaign-archive"
    );
    await healMisarchivedJoinedCampaigns(userId);
  } catch (err) {
    console.error("[getPlanStatus] joined-campaign heal skipped:", err);
  }

  // OWN active campaigns only — archived campaigns don't consume a slot, and
  // joined brand/community program replicas (masterCampaignId set) never count
  // toward the personal cap, so they must not drive needsReconcile.
  const campaignCount = await prisma.campaign.count({
    where: { userId, archivedAt: null, masterCampaignId: null },
  });

  // Forced downgrade reconcile: if the user has MORE active campaigns than
  // their effective plan allows (a trial-end or Stripe downgrade left them
  // over-limit), they must pick which to keep before using the app. This is
  // the choke point the ReconcileGate reads, mirroring `needsDecision`.
  const campaignLimit = limits.campaigns;
  const needsReconcile =
    campaignLimit !== Infinity && campaignCount > campaignLimit;

  // Pass the whole row: it was selected with EFFECTIVE_PLAN_SELECT, so it
  // carries the post budget and the gate derives it. Rebuilding a literal here
  // is what would silently drop it.
  const needsDecision = needsTrialDecision(user, new Date(now));

  return {
    plan,
    storedPlan: user.plan,
    planExpiresAt: user.planExpiresAt,
    isPro,
    isMax,
    isAdmin,
    trialUser,
    trialDecisionMade: user.trialDecisionMade,
    needsDecision,
    // Forced downgrade reconcile gate (campaigns over the new cap). The client
    // ReconcileGate blocks the app and routes to /reconcile when this is true.
    needsReconcile,
    limits,
    trial: {
      isTrialing,
      trialExpired: !isPro && trialExpired,
      trialEndsAt: user.trialEndsAt,
      // The trial's own budget — settled posts out of TRIAL_FREE_POSTS. NOT the
      // daily post cap below, and NOT the dead `User.trialPostsUsed` column.
      trialPostsUsed,
      trialPostsLimit: TRIAL_FREE_POSTS,
      postsUsed: trialPostsUsed,
      postsLimit: limits.postsPerDay,
      campaignsUsed: user.trialCampaignsUsed,
      campaignsLimit: limits.campaigns,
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
    isAdmin: false,
    // Not a real trial — a leader viewing-as is not on a creator trial. Leaving
    // these false avoids the Sidebar rendering trial countdown CTAs over the
    // creator's app while impersonating.
    trialUser: false,
    trialDecisionMade: true,
    needsDecision: false,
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
      trialPostsUsed: 0,
      trialPostsLimit: TRIAL_FREE_POSTS,
      postsUsed: 0,
      postsLimit: limits.postsPerDay,
      campaignsUsed: 0,
      campaignsLimit: limits.campaigns,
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
