/**
 * Plan enforcement helpers.
 * Call these in API routes before creating posts or campaigns.
 *
 * New model:
 * - Every user gets a 7-day free trial with full Pro features (no credit card)
 * - After trial: $30/mo or $240/yr
 * - FREE plan = trial or expired trial
 * - PRO plan = active Stripe subscription
 * - ADMIN plan = unlimited everything, set via admin panel
 */
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requireSession } from "@/lib/session";
import { needsTrialDecision } from "@/lib/trial-gate";

export type LimitCheckResult =
  | { allowed: true }
  | { allowed: false; reason: string };

const PRO_DAILY_UPLOAD_LIMIT = 30;
const FREE_DAILY_UPLOAD_LIMIT = 3;
const PRO_MAX_CAMPAIGNS = 5;
const FREE_MAX_CAMPAIGNS = 1;

/** Check whether a user's trial is still active. */
function isTrialActive(trialEndsAt: Date | null): boolean {
  if (!trialEndsAt) return false;
  return trialEndsAt.getTime() > Date.now();
}

export async function canCreatePost(userId: string): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  if (user.plan === "ADMIN" || user.plan === "PRO") return { allowed: true };

  // During trial: full access
  if (isTrialActive(user.trialEndsAt)) return { allowed: true };

  return {
    allowed: false,
    reason: "Your free trial has expired. Subscribe to Pro to continue creating posts.",
  };
}

export async function canCreateCampaign(userId: string): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  if (user.plan === "ADMIN") return { allowed: true };

  const hasAccess = user.plan === "PRO" || isTrialActive(user.trialEndsAt);
  if (!hasAccess) {
    return {
      allowed: false,
      reason: "Your free trial has expired. Subscribe to Pro to continue creating campaigns.",
    };
  }

  // Trial gets Pro limits; expired trial (free) gets limited
  const isProOrTrial = user.plan === "PRO" || isTrialActive(user.trialEndsAt);
  const maxCampaigns = isProOrTrial ? PRO_MAX_CAMPAIGNS : FREE_MAX_CAMPAIGNS;
  const campaignCount = await prisma.campaign.count({ where: { userId } });
  if (campaignCount >= maxCampaigns) {
    return {
      allowed: false,
      reason: isProOrTrial
        ? `Campaign limit reached (${maxCampaigns} max). Delete a campaign to create a new one.`
        : `Free plan allows ${FREE_MAX_CAMPAIGNS} campaign. Upgrade to Pro for up to ${PRO_MAX_CAMPAIGNS} campaigns.`,
    };
  }

  return { allowed: true };
}

/** Call after successfully creating a post on a FREE plan (legacy tracking). */
export async function incrementPostUsage(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true },
  });
  if (user?.plan !== "PRO" && user?.plan !== "ADMIN") {
    await prisma.user.update({
      where: { id: userId },
      data: { trialPostsUsed: { increment: 1 } },
    });
  }
}

/** Call after successfully creating a campaign on a FREE plan (legacy tracking). */
export async function incrementCampaignUsage(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true },
  });
  if (user?.plan !== "PRO" && user?.plan !== "ADMIN") {
    await prisma.user.update({
      where: { id: userId },
      data: { trialCampaignsUsed: { increment: 1 } },
    });
  }
}

/** Check whether a user can upload a video (PRO / active trial: 30/day). */
export async function canUploadVideo(userId: string): Promise<LimitCheckResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      trialEndsAt: true,
      dailyUploadCount: true,
      dailyUploadDate: true,
    },
  });
  if (!user) return { allowed: false, reason: "User not found" };

  if (user.plan === "ADMIN") return { allowed: true };

  const hasAccess = user.plan === "PRO" || isTrialActive(user.trialEndsAt);
  if (!hasAccess) {
    return {
      allowed: false,
      reason: "Your free trial has expired. Subscribe to Pro to upload videos.",
    };
  }

  // Reset count if the stored date is not today (UTC)
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const storedDate = user.dailyUploadDate ? new Date(user.dailyUploadDate) : null;
  const isToday =
    storedDate !== null &&
    storedDate.getUTCFullYear() === today.getUTCFullYear() &&
    storedDate.getUTCMonth() === today.getUTCMonth() &&
    storedDate.getUTCDate() === today.getUTCDate();

  const currentCount = isToday ? user.dailyUploadCount : 0;
  // Trial gets Pro limits; expired trial (free) gets limited
  const isProOrTrial = user.plan === "PRO" || isTrialActive(user.trialEndsAt);
  const dailyLimit = isProOrTrial ? PRO_DAILY_UPLOAD_LIMIT : FREE_DAILY_UPLOAD_LIMIT;

  if (currentCount >= dailyLimit) {
    return {
      allowed: false,
      reason: user.plan === "PRO"
        ? `Daily upload limit reached (${dailyLimit}/day). Try again tomorrow.`
        : `Free trial upload limit reached (${dailyLimit}/day). Upgrade to Pro for ${PRO_DAILY_UPLOAD_LIMIT}/day.`,
    };
  }

  return { allowed: true };
}

/** Increment the daily upload counter after a successful presign. */
export async function incrementUploadCount(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { dailyUploadDate: true },
  });

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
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
 * Syncs the user's plan from Stripe if they have a stripeCustomerId but
 * the DB shows FREE with no subscription. Handles missed webhooks.
 */
export async function syncPlanFromStripe(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, stripeCustomerId: true, stripeSubscriptionId: true, trialEndsAt: true },
  });
  if (!user) return;

  // Never touch ADMIN plan — it's manually set
  if (user.plan === "ADMIN") return;

  // If plan is FREE and subscriptionId was explicitly cleared (admin override),
  // don't re-sync from Stripe — respect the manual override
  if (user.plan === "FREE" && !user.stripeSubscriptionId) return;

  // Trial users on PRO without a real Stripe subscription.
  //
  // An expired trial is NOT auto-downgraded here. Trial end forces an
  // explicit pricing decision instead: the app routes the user to
  // /pricing/decide where they choose Free or Pro, and that choice flips
  // `trialDecisionMade` (see app/api/pricing/decision/*). Auto-mutating the
  // plan here would silently strip Pro before the user ever decides — the
  // exact behaviour this feature removes. Leave the plan untouched.
  if (user.plan === "PRO" && !user.stripeSubscriptionId) {
    return;
  }

  // Admin-override PRO/ADMIN (stripeSubscriptionId === "admin-override")
  // is not backed by a real Stripe subscription — never sync it.
  if (user.stripeSubscriptionId === "admin-override") return;

  if (!user.stripeCustomerId) return;

  // If DB already shows PRO with a real subscription, re-verify it against
  // Stripe rather than early-returning (scenarios P0-2). If a renewal failed
  // and dunning was exhausted, or a `subscription.deleted` webhook was
  // missed, the DB stays PRO forever — this lazy check on the next request
  // catches it. The `active`-list query below already downgrades when no
  // active subscription is found.

  try {
    const subscriptions = await stripe.subscriptions.list({
      customer: user.stripeCustomerId,
      status: "active",
      limit: 1,
    });

    const activeSub = subscriptions.data[0];
    if (activeSub) {
      const priceId = activeSub.items.data[0]?.price.id ?? null;
      const planExpiresAt = activeSub.cancel_at
        ? new Date(activeSub.cancel_at * 1000)
        : null;

      await prisma.user.update({
        where: { id: userId },
        data: {
          plan: "PRO",
          stripeSubscriptionId: activeSub.id,
          stripePriceId: priceId,
          planExpiresAt,
        },
      });
    } else if (user.plan === "PRO") {
      // No `active` subscription, but DB says PRO. Before downgrading, check
      // for a `past_due` / `trialing` subscription — those are dunning/grace
      // states (scenarios P1-9): Stripe is still trying to collect, so keep
      // Pro. Only downgrade when the subscription is genuinely gone
      // (canceled / unpaid / incomplete_expired / no subscription at all).
      const graceSubs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "past_due",
        limit: 1,
      });
      const trialingSubs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "trialing",
        limit: 1,
      });
      if (graceSubs.data.length > 0 || trialingSubs.data.length > 0) {
        return; // still in a billing grace window — keep Pro
      }

      // Dunning exhausted (or subscription deleted) — downgrade.
      await prisma.user.update({
        where: { id: userId },
        data: {
          plan: "FREE",
          stripeSubscriptionId: null,
          stripePriceId: null,
          planExpiresAt: null,
        },
      });
      // Disable auto warmup on all accounts (Pro feature)
      await prisma.connectedAccount.updateMany({
        where: { userId },
        data: { autoWarmup: false },
      });
    }
  } catch (err) {
    // Don't break the request if Stripe is unreachable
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
    // Cancel known subscription ID if present (skip sentinel values like "admin-override")
    if (user.stripeSubscriptionId && user.stripeSubscriptionId.startsWith("sub_")) {
      await stripe.subscriptions.cancel(user.stripeSubscriptionId);
    } else if (user.stripeCustomerId) {
      // Fallback: check Stripe for any active subscriptions
      const subs = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "active",
        limit: 10,
      });
      await Promise.all(
        subs.data.map((sub) => stripe.subscriptions.cancel(sub.id))
      );
    }
  } catch (err) {
    console.error("[cancelStripeSubscription] Failed:", err);
    // Don't block deletion — log and continue
  }
}

/**
 * API guard for Pro-only routes (e.g. the Inspiration page content APIs).
 *
 * Returns `{ userId }` when the session user has Pro access (PRO plan, ADMIN
 * plan, or an active trial), otherwise an `error` NextResponse — 401 when
 * unauthenticated, 403 when the plan is too low. Mirrors the requireSession /
 * requireAdmin pattern used across the API layer.
 */
export async function requireProUser(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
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

  const hasProAccess =
    user.plan === "PRO" ||
    user.plan === "ADMIN" ||
    isTrialActive(user.trialEndsAt);

  if (!hasProAccess) {
    return {
      userId: null,
      error: NextResponse.json(
        {
          error:
            "This is a Pro feature. Upgrade to Pro to access Inspiration Creators.",
        },
        { status: 403 },
      ),
    };
  }

  return { userId: userId!, error: null };
}

/**
 * Server-component variant of `requireProUser`. Use at the top of a Next.js
 * Page or Layout to hard-block free users:
 *
 *   import { redirectIfNotPro } from "@/lib/plan";
 *   export default async function Page() {
 *     await redirectIfNotPro();
 *     return ...;
 *   }
 *
 * - Unauthenticated → redirect to /login.
 * - Free plan (no active trial) → redirect to /billing?from=<pathname>.
 * - PRO / ADMIN / active-trial users → returns void; caller continues.
 *
 * Always call this BEFORE rendering Pro-only content — the sidebar nav
 * filter is UX-only; this is the authoritative gate.
 */
export async function redirectIfNotPro(): Promise<void> {
  const { redirect } = await import("next/navigation");
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!session?.user || !userId) {
    redirect("/login");
    return; // unreachable — redirect() throws — but keeps TS narrowing happy
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, trialEndsAt: true },
  });
  if (!user) {
    redirect("/login");
    return;
  }
  const hasProAccess =
    user.plan === "PRO" ||
    user.plan === "ADMIN" ||
    isTrialActive(user.trialEndsAt);
  if (!hasProAccess) {
    redirect("/billing");
  }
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
      dailyUploadCount: true,
      dailyUploadDate: true,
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

  // Calculate today's upload count (reset if date rolled over)
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const storedDate = user.dailyUploadDate ? new Date(user.dailyUploadDate) : null;
  const isUploadToday =
    storedDate !== null &&
    storedDate.getUTCFullYear() === today.getUTCFullYear() &&
    storedDate.getUTCMonth() === today.getUTCMonth() &&
    storedDate.getUTCDate() === today.getUTCDate();
  const uploadsToday = isUploadToday ? user.dailyUploadCount : 0;

  const isAdmin = user.plan === "ADMIN";
  const isPro = user.plan === "PRO" || isAdmin;
  // Trial user = PRO plan but no Stripe subscription (hasn't paid yet)
  const trialUser = isPro && !user.stripeSubscriptionId && isTrialing;

  // Trial-end forced pricing decision: when the trial has expired and the
  // user has not yet chosen Free or Pro, the app gates them to /pricing/decide.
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
    plan: user.plan,
    planExpiresAt: user.planExpiresAt,
    isPro,
    isAdmin,
    trialUser,
    trialDecisionMade: user.trialDecisionMade,
    needsDecision,
    trial: {
      isTrialing,
      trialExpired: !isPro && trialExpired,
      daysLeft,
      trialEndsAt: user.trialEndsAt,
      postsUsed: user.trialPostsUsed,
      postsLimit: 9999,
      campaignsUsed: user.trialCampaignsUsed,
      campaignsLimit: isAdmin ? 9999 : (isPro || isTrialing) ? PRO_MAX_CAMPAIGNS : FREE_MAX_CAMPAIGNS,
    },
    uploads: {
      today: uploadsToday,
      limit: isAdmin ? 9999 : (isPro || isTrialing) ? PRO_DAILY_UPLOAD_LIMIT : FREE_DAILY_UPLOAD_LIMIT,
    },
  };
}
