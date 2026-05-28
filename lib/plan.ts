/**
 * Plan enforcement helpers.
 * Call these in API routes before creating posts, campaigns, uploads, or
 * paid-tier features.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth";
import { utcStartOfDay } from "@/lib/date-utc";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { planForPriceId, stripe } from "@/lib/stripe";
import { needsTrialDecision } from "@/lib/trial-gate";

export type Plan = "FREE" | "PRO" | "MAX" | "ADMIN";

export type LimitCheckResult =
  | { allowed: true }
  | { allowed: false; reason: string };

export const PLAN_LIMITS = {
  FREE: { campaigns: 1, postsPerDay: 3, refreshesPerDay: 1, warmupsPerDay: 0 },
  PRO: { campaigns: 3, postsPerDay: 10, refreshesPerDay: 3, warmupsPerDay: 10 },
  MAX: { campaigns: 7, postsPerDay: 25, refreshesPerDay: 5, warmupsPerDay: 25 },
  ADMIN: {
    campaigns: Infinity,
    postsPerDay: Infinity,
    refreshesPerDay: Infinity,
    warmupsPerDay: Infinity,
  },
} as const satisfies Record<
  Plan,
  {
    campaigns: number;
    postsPerDay: number;
    refreshesPerDay: number;
    warmupsPerDay: number;
  }
>;

/** Check whether a user's trial is still active. */
function isTrialActive(trialEndsAt: Date | null): boolean {
  if (!trialEndsAt) return false;
  return trialEndsAt.getTime() > Date.now();
}

function effectivePlan(user: { plan: Plan; trialEndsAt: Date | null }): Plan {
  if (user.plan === "ADMIN") return "ADMIN";
  return isTrialActive(user.trialEndsAt) ? "MAX" : user.plan;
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
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectivePlan(user as { plan: Plan; trialEndsAt: Date | null });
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

export async function canCreateCampaign(userId: string): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectivePlan(user as { plan: Plan; trialEndsAt: Date | null });
  const limit = PLAN_LIMITS[plan].campaigns;
  if (limit === Infinity) return { allowed: true };

  const campaignCount = await prisma.campaign.count({ where: { userId } });
  if (campaignCount >= limit) {
    return {
      allowed: false,
      reason: `Campaign limit reached (${formatLimit(limit)} max). Delete a campaign to create a new one.`,
    };
  }

  return { allowed: true };
}

export async function canCreateWarmupSession(
  userId: string,
): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  const plan = effectivePlan(user as { plan: Plan; trialEndsAt: Date | null });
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

/**
 * Syncs the user's plan from Stripe if they have a real subscription. Handles
 * missed webhooks and maps Stripe price IDs to PRO vs MAX.
 */
export async function syncPlanFromStripe(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      stripeCustomerId: true,
      stripeSubscriptionId: true,
      trialEndsAt: true,
    },
  });
  if (!user) return;

  if (user.plan === "ADMIN") return;
  if (user.plan === "FREE" && !user.stripeSubscriptionId) return;
  if ((user.plan === "PRO" || user.plan === "MAX") && !user.stripeSubscriptionId) return;
  if (user.stripeSubscriptionId === "admin-override") return;
  if (!user.stripeCustomerId) return;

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
      if (!plan) return;
      const planExpiresAt = activeSub.cancel_at
        ? new Date(activeSub.cancel_at * 1000)
        : null;

      await prisma.user.update({
        where: { id: userId },
        data: {
          plan,
          stripeSubscriptionId: activeSub.id,
          stripePriceId: priceId,
          planExpiresAt,
        },
      });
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
        if (!plan) return;
        const planExpiresAt = trialingSub.cancel_at
          ? new Date(trialingSub.cancel_at * 1000)
          : null;
        await prisma.user.update({
          where: { id: userId },
          data: {
            plan,
            stripeSubscriptionId: trialingSub.id,
            stripePriceId: priceId,
            planExpiresAt,
          },
        });
        return;
      }

      const graceSubs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "past_due",
        limit: 1,
      });
      if (graceSubs.data.length > 0) return;

      await prisma.user.update({
        where: { id: userId },
        data: {
          plan: "FREE",
          stripeSubscriptionId: null,
          stripePriceId: null,
          planExpiresAt: null,
        },
      });
      await prisma.connectedAccount.updateMany({
        where: { userId },
        data: { autoWarmup: false },
      });
    }
  } catch (err) {
    console.error("[syncPlanFromStripe] Failed:", err);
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
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) {
    return {
      userId: null,
      error: NextResponse.json({ error: "User not found" }, { status: 404 }),
    };
  }

  const plan = effectivePlan(user as { plan: Plan; trialEndsAt: Date | null });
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
  return requirePlanAccess(["PRO", "MAX", "ADMIN"], "Pro");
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
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!session?.user || !userId) {
    redirect("/login");
    return;
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) {
    redirect("/login");
    return;
  }
  const plan = effectivePlan(user as { plan: Plan; trialEndsAt: Date | null });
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
      plan: true,
      planExpiresAt: true,
      trialEndsAt: true,
      trialPostsUsed: true,
      trialCampaignsUsed: true,
      trialDecisionMade: true,
      stripeSubscriptionId: true,
    },
  });
  if (!user) return null;

  const now = Date.now();
  const trialEndsAt = user.trialEndsAt ? user.trialEndsAt.getTime() : null;
  const isTrialing = trialEndsAt !== null && trialEndsAt > now;
  const trialExpired = trialEndsAt !== null && trialEndsAt <= now;
  const daysLeft = isTrialing
    ? Math.max(0, Math.ceil((trialEndsAt! - now) / (1000 * 60 * 60 * 24)))
    : 0;

  const dbPlan = user.plan as Plan;
  const plan = effectivePlan({ plan: dbPlan, trialEndsAt: user.trialEndsAt });
  const isAdmin = plan === "ADMIN";
  const isPro = plan === "PRO" || plan === "MAX" || isAdmin;
  const isMax = plan === "MAX" || isAdmin;
  const trialUser = isTrialing && !user.stripeSubscriptionId;
  const limits = PLAN_LIMITS[plan];
  const postsToday = await countPostsCreatedToday(userId);
  const campaignCount = await prisma.campaign.count({ where: { userId } });

  const needsDecision = needsTrialDecision(
    {
      plan: user.plan,
      stripeSubscriptionId: user.stripeSubscriptionId,
      trialEndsAt: user.trialEndsAt,
      trialDecisionMade: user.trialDecisionMade,
    },
    new Date(now),
  );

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
    limits,
    trial: {
      isTrialing,
      trialExpired: !isPro && trialExpired,
      daysLeft,
      trialEndsAt: user.trialEndsAt,
      postsUsed: user.trialPostsUsed,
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
