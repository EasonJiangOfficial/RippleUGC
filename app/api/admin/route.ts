/**
 * GET /api/admin — return platform-wide stats (requires ADMIN session)
 *
 * The old POST /api/admin password-login endpoint has been removed.
 * Admin access is now granted by setting adminRole = "ADMIN" on the User row
 * in the database. Authentication goes through the normal NextAuth session flow.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { startOfDay, subDays } from "date-fns";
import { requireAdmin } from "@/lib/admin-auth";
import { ADMIN_OVERRIDE_SUBSCRIPTION_ID, cancelStripeSubscription } from "@/lib/plan";
import { demoteUltraDriveFolders } from "@/lib/drive/demote-ultra-folders";
import { z } from "zod";
import { PRICING } from "@/lib/pricing-display";
import { PLANS } from "@/lib/stripe";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

// ─── User row → response shape ─────────────────────────────────────────────
// Shared by the Stats-tab leaderboard (topUsers) and the Manage-tab full
// creators list (allUsers). Keep the field set identical so the same row
// component can render either list.

interface UserRowInput {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  adminRole: string;
  emailOnOpsAlerts: boolean;
  onboardingCompleted: boolean;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  _count: { scheduledPosts: number };
}

/** Org affiliations derived from BrandMembership + BrandTeamMember rows —
 *  accounts can hold several at once (e.g. community leader + brand creator). */
export interface UserAffiliations {
  communities: string[];
  brands: string[];
  /** Org names where the user holds a TEAM SEAT (BrandTeamMember) — staff of
   *  a community/brand rather than (or in addition to) a creator member. */
  staff: string[];
}

function mapUserRow(
  u: UserRowInput,
  affiliations?: Map<string, UserAffiliations>,
) {
  const isTrialUser =
    (u.plan === "PRO" || u.plan === "MAX") &&
    !u.stripeSubscriptionId &&
    u.trialEndsAt &&
    u.trialEndsAt.getTime() > Date.now();
  const trialDaysLeft = u.trialEndsAt
    ? Math.max(
        0,
        Math.ceil((u.trialEndsAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)),
      )
    : 0;
  const aff = affiliations?.get(u.id);
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    plan: u.plan,
    adminRole: u.adminRole,
    emailOnOpsAlerts: u.emailOnOpsAlerts,
    onboardingCompleted: u.onboardingCompleted,
    postCount: u._count.scheduledPosts,
    trialUser: !!isTrialUser,
    trialDaysLeft: isTrialUser ? trialDaysLeft : null,
    trialEndsAt: u.trialEndsAt?.toISOString() ?? null,
    communities: aff?.communities ?? [],
    brands: aff?.brands ?? [],
    staff: aff?.staff ?? [],
  };
}

export function monthlyRevenueForSubscription(user: {
  plan: string;
  stripePriceId: string | null;
}): number {
  switch (user.stripePriceId) {
    case PLANS.PRO.monthlyPriceId:
      return PRICING.pro.monthly;
    case PLANS.PRO.yearlyPriceId:
      return PRICING.pro.yearlyMonthly;
    case PLANS.MAX.monthlyPriceId:
      return PRICING.max.monthly;
    case PLANS.MAX.yearlyPriceId:
      return PRICING.max.yearlyMonthly;
    default:
      if (user.plan === "PRO") return PRICING.pro.monthly;
      if (user.plan === "MAX") return PRICING.max.monthly;
      return 0;
  }
}

// ─── GET — return stats ──────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const now = new Date();
  const oneDayAgo = subDays(now, 1);
  const sevenDaysAgo = subDays(now, 7);
  const thirtyDaysAgo = subDays(now, 30);

  // Run all queries in parallel
  const [
    totalUsers,
    freeUsers,
    proUsers,
    nonPayingMaxUsers,
    adminUsers,
    activeUsers7d,
    newUsersToday,
    newUsersWeek,
    newUsersMonth,
    totalPosts,
    scheduledPosts,
    publishedPosts,
    failedPosts,
    topUsers,
    allUsers,
    totalSessions,
    completedSessions,
    failedSessions,
    activeSubscriptionUsers,
    // Signup trend (last 30 days, grouped by date)
    signupTrend,
    // Brand analytics
    totalBrands,
    brandUsers,
    totalPayments,
    sentPayments,
    pendingPayments,
    totalPaymentVolume,
    sentPaymentVolume,
    // TikTok active-creator cap failures (the reason only lives in PostLog.message).
    tiktokCapFailures24h,
    tiktokCapFailures7d,
    // Affiliation badges (Manage tab)
    allMemberships,
    allTeamSeats,
  ] = await Promise.all([
    // User analytics
    prisma.user.count(),
    prisma.user.count({ where: { plan: "FREE" } }),
    // "Pro Users" = genuinely COMMITTED Pro/Max — a real Stripe subscription OR
    // the admin-override grant. Registration sets plan="MAX" for the 7-day
    // trial and it is never auto-downgraded, so a plain `plan IN (PRO,MAX)`
    // count folds in every active + lapsed-undecided trial (stripeSubscriptionId
    // = null) and badly inflates the "paying" number. Filtering on a non-null
    // subscription id excludes those non-paying MAX rows. (effectivePlan now
    // gates their ACCESS to FREE; this fixes the COUNT.)
    prisma.user.count({
      where: {
        plan: { in: ["PRO", "MAX"] },
        stripeSubscriptionId: { not: null },
      },
    }),
    // Non-paying MAX rows — active OR lapsed trials still on plan=MAX with no
    // real subscription. Surfaced so the inflation is visible, not hidden.
    prisma.user.count({
      where: { plan: { in: ["PRO", "MAX"] }, stripeSubscriptionId: null },
    }),
    prisma.user.count({ where: { plan: "ADMIN" } }),
    prisma.user.count({
      where: {
        scheduledPosts: {
          some: { createdAt: { gte: sevenDaysAgo } },
        },
      },
    }),
    prisma.user.count({
      where: {
        createdAt: { gte: startOfDay(now) },
      },
    }),
    prisma.user.count({
      where: { createdAt: { gte: sevenDaysAgo } },
    }),
    prisma.user.count({
      where: { createdAt: { gte: thirtyDaysAgo } },
    }),

    // Posting analytics
    prisma.scheduledPost.count(),
    prisma.scheduledPost.count({ where: { status: "SCHEDULED" } }),
    prisma.scheduledPost.count({ where: { status: "PUBLISHED" } }),
    prisma.scheduledPost.count({ where: { status: "FAILED" } }),

    // Top 10 most active users (used by the Stats tab leaderboard widget).
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        adminRole: true,
        emailOnOpsAlerts: true,
        onboardingCompleted: true,
        trialEndsAt: true,
        stripeSubscriptionId: true,
        _count: { select: { scheduledPosts: true } },
      },
      orderBy: { scheduledPosts: { _count: "desc" } },
      take: 10,
    }),

    // All users (used by the Manage tab "Creators" list). Newest first
    // so freshly-seeded accounts (e.g. the App Review reviewer) surface
    // immediately. Capped at 500 as a safety net — paginate later if we
    // ever grow past that.
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        adminRole: true,
        emailOnOpsAlerts: true,
        onboardingCompleted: true,
        trialEndsAt: true,
        stripeSubscriptionId: true,
        _count: { select: { scheduledPosts: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    }),

    // Bot analytics
    prisma.engagementSession.count(),
    prisma.engagementSession.count({ where: { status: "COMPLETED" } }),
    prisma.engagementSession.count({ where: { status: "FAILED" } }),

    // Revenue — ONLY genuinely-paying PRO/MAX subscribers. A real Stripe
    // `sub_` excludes app-level trials (null sub) and admin comps
    // ("admin-override"); the explicit trial guard below additionally drops
    // anyone still inside a free trial (e.g. a Stripe-native trialing sub) so
    // a trial is never counted as revenue until it converts (owner's ask).
    prisma.user.findMany({
      where: {
        plan: { in: ["PRO", "MAX"] },
        stripeSubscriptionId: { startsWith: "sub_" },
        OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: now } }],
      },
      select: { plan: true, stripePriceId: true },
    }),

    // Signup trend — raw query to group by date
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT DATE("createdAt") as date, COUNT(*)::bigint as count
      FROM "User"
      WHERE "createdAt" >= ${thirtyDaysAgo}
      GROUP BY DATE("createdAt")
      ORDER BY date ASC
    `,

    // Brand analytics
    prisma.user.count({ where: { role: "BRAND" } }),
    prisma.user.findMany({
      where: { role: "BRAND" },
      select: {
        id: true,
        email: true,
        brandName: true,
        adminRole: true,
        orgType: true,
        createdAt: true,
        onboardingCompleted: true,
        _count: {
          select: {
            brandCampaigns: true,
          },
        },
        brandCampaigns: {
          select: {
            id: true,
            name: true,
            _count: {
              select: {
                scheduledPosts: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
    prisma.payment.count(),
    prisma.payment.count({ where: { status: "SENT" } }),
    prisma.payment.count({ where: { status: "PENDING" } }),
    prisma.payment.aggregate({ _sum: { amount: true } }),
    prisma.payment.aggregate({
      where: { status: "SENT" },
      _sum: { amount: true },
    }),
    // TikTok cap-failure log lines (publishing health). The cap reason is stored
    // ONLY as free text in PostLog.message, so we match on it; admin-only +
    // time-windowed so the un-indexed substring scan stays bounded.
    prisma.postLog.count({
      where: {
        level: "ERROR",
        createdAt: { gte: oneDayAgo },
        message: { contains: "reached_active_user_cap" },
      },
    }),
    prisma.postLog.count({
      where: {
        level: "ERROR",
        createdAt: { gte: sevenDaysAgo },
        message: { contains: "reached_active_user_cap" },
      },
    }),
    // Affiliation badges: every creator-side org membership and every org-team
    // seat, with the org's kind + display name. Joined onto the user lists
    // below so the Manage tab can badge accounts as COMMUNITY / BRAND (e.g. a
    // free creator who is a community leader still reads as "community").
    prisma.brandMembership.findMany({
      select: {
        creatorId: true,
        brand: {
          select: { orgType: true, brandName: true, name: true, email: true },
        },
      },
    }),
    prisma.brandTeamMember.findMany({
      select: {
        userId: true,
        brand: {
          select: { orgType: true, brandName: true, name: true, email: true },
        },
      },
    }),
  ]);

  // Fold memberships + team seats into per-user affiliation badge lists.
  // Dedupe org names per user (a leader who is also a member of the same org
  // gets one badge, not two).
  const affiliationsByUser = new Map<string, UserAffiliations>();
  const addAffiliation = (
    userId: string,
    org: { orgType: string; brandName: string | null; name: string | null; email: string },
    opts?: { staff?: boolean },
  ) => {
    const entry =
      affiliationsByUser.get(userId) ?? { communities: [], brands: [], staff: [] };
    const label = org.brandName || org.name || org.email;
    const bucket =
      org.orgType === COMMUNITY_ORG_TYPE ? entry.communities : entry.brands;
    if (!bucket.includes(label)) bucket.push(label);
    // Team seats additionally mark the account as STAFF of that org (distinct
    // from being one of its creators — owner ask 2026-07-01).
    if (opts?.staff && !entry.staff.includes(label)) entry.staff.push(label);
    affiliationsByUser.set(userId, entry);
  };
  for (const m of allMemberships) addAffiliation(m.creatorId, m.brand);
  for (const t of allTeamSeats) addAffiliation(t.userId, t.brand, { staff: true });

  // Average posts per user
  const avgPostsPerUser =
    totalUsers > 0 ? Math.round((totalPosts / totalUsers) * 10) / 10 : 0;
  const activeSubscriptions = activeSubscriptionUsers.length;
  const mrr = activeSubscriptionUsers.reduce(
    (sum, user) => sum + monthlyRevenueForSubscription(user),
    0,
  );

  return NextResponse.json({
    users: {
      total: totalUsers,
      free: freeUsers,
      pro: proUsers,
      // Active/lapsed trials still on plan=MAX with no real subscription — NOT
      // paying. Surfaced so "Pro Users" stays a true paying count.
      nonPayingMax: nonPayingMaxUsers,
      admin: adminUsers,
      active7d: activeUsers7d,
      newToday: newUsersToday,
      newThisWeek: newUsersWeek,
      newThisMonth: newUsersMonth,
      signupTrend: signupTrend.map((r) => ({
        date: r.date,
        count: Number(r.count),
      })),
    },
    posts: {
      total: totalPosts,
      scheduled: scheduledPosts,
      published: publishedPosts,
      failed: failedPosts,
      avgPerUser: avgPostsPerUser,
      topUsers: topUsers.map((u) => mapUserRow(u, affiliationsByUser)),
      allUsers: allUsers.map((u) => mapUserRow(u, affiliationsByUser)),
    },
    publishing: {
      // How often TikTok's app-level posting cap (reached_active_user_cap) is
      // being hit — the signal for whether PFM's shared TikTok client quota
      // needs raising (or we move to our own audited TikTok app).
      tiktokCapFailures24h,
      tiktokCapFailures7d,
    },
    bot: {
      totalSessions,
      completed: completedSessions,
      failed: failedSessions,
    },
    revenue: {
      activeSubscriptions,
      mrr,
    },
    brands: {
      total: totalBrands,
      brandList: brandUsers.map((b) => ({
        id: b.id,
        email: b.email,
        brandName: b.brandName,
        orgType: b.orgType,
        createdAt: b.createdAt,
        onboardingCompleted: b.onboardingCompleted,
        campaignCount: b._count.brandCampaigns,
        campaigns: b.brandCampaigns.map((c) => ({
          id: c.id,
          name: c.name,
          postCount: c._count.scheduledPosts,
        })),
      })),
      payments: {
        total: totalPayments,
        sent: sentPayments,
        pending: pendingPayments,
        totalVolume: toNum(totalPaymentVolume._sum.amount),
        sentVolume: toNum(sentPaymentVolume._sum.amount),
      },
    },
  });
}

// ─── PATCH — update a user's plan (admin only) ───────────────────────────────

const updateUserSchema = z.object({
  userId: z.string().min(1),
  plan: z.enum(["FREE", "PRO", "MAX", "ULTRA", "ADMIN"]).optional(),
  // adminRole is a separate field from `plan`: it controls /admin access AND
  // the posting-gate bypass in canPostForUser(). Flipping plan does NOT
  // change adminRole. Self-demotion is allowed (we don't block the caller
  // from demoting their own row) — the caller can run the seed script if
  // they lock themselves out. REVIEWER must be settable here (cross-feature
  // P1-3): the entire direct-provider routing depends on it, and there was
  // previously no way to grant or revoke it via the panel.
  adminRole: z.enum(["USER", "ADMIN", "REVIEWER"]).optional(),
  emailOnOpsAlerts: z.boolean().optional(),
  onboardingCompleted: z.boolean().optional(),
  trialDays: z.number().int().min(0).max(365).optional(),
}).refine(
  (data) =>
    data.plan !== undefined ||
    data.adminRole !== undefined ||
    data.emailOnOpsAlerts !== undefined ||
    data.onboardingCompleted !== undefined ||
    data.trialDays !== undefined,
  { message: "At least one field to update must be provided" },
).refine(
  // `plan` and `trialDays` both write `updateData.plan` — sending both made
  // `trialDays` silently clobber an explicit `plan` (cross-feature P1-2).
  // Reject the ambiguous combination so the admin's intent is never guessed.
  (data) => !(data.plan !== undefined && data.trialDays !== undefined),
  { message: "Set either `plan` or `trialDays`, not both. They conflict." },
);

async function patchHandler(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await parseJsonBody(req);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { userId, plan, adminRole, emailOnOpsAlerts, onboardingCompleted, trialDays } = parsed.data;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, plan: true, stripeSubscriptionId: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // Guard against the trial action clobbering a real Stripe subscription.
  // Setting trialDays would null out `stripeSubscriptionId` even when the
  // user has an active paid sub on Stripe's side — silently desyncing
  // local state from Stripe (post-mortem #10). Real Stripe IDs start with
  // `sub_`; `"admin-override"` is the internal sentinel used by /plan=PRO,
  // both nulls and that sentinel are fine to clobber, anything else means
  // there's a real subscription that must be cancelled FIRST on Stripe.
  if (
    trialDays !== undefined &&
    typeof user.stripeSubscriptionId === "string" &&
    user.stripeSubscriptionId.startsWith("sub_")
  ) {
    return NextResponse.json(
      {
        error:
          "User has an active Stripe subscription (" +
          user.stripeSubscriptionId +
          "). Cancel it on Stripe first, then re-apply the trial. Setting it here would desync local state.",
      },
      { status: 409 },
    );
  }

  // Build the update payload
  const updateData: import("@prisma/client").Prisma.UserUpdateInput = {};

  if (plan !== undefined) {
    updateData.plan = plan;
    if (plan === "FREE") {
      // Cancel the active Stripe subscription before clearing DB fields
      await cancelStripeSubscription(userId);
      updateData.stripeSubscriptionId = null;
      updateData.stripePriceId = null;
      updateData.planExpiresAt = null;
    } else if (
      plan === "PRO" ||
      plan === "MAX" ||
      plan === "ULTRA" ||
      plan === "ADMIN"
    ) {
      // Mark as admin-override so syncPlanFromStripe doesn't downgrade.
      // ULTRA is always an operator comp (apply-approved, never self-serve),
      // so it takes the exact same sentinel treatment as a PRO/MAX grant.
      updateData.stripeSubscriptionId = ADMIN_OVERRIDE_SUBSCRIPTION_ID;
    }
  }

  if (adminRole !== undefined) {
    updateData.adminRole = adminRole;
  }

  if (emailOnOpsAlerts !== undefined) {
    updateData.emailOnOpsAlerts = emailOnOpsAlerts;
  }

  if (onboardingCompleted !== undefined) {
    updateData.onboardingCompleted = onboardingCompleted;
  }

  if (trialDays !== undefined) {
    if (trialDays === 0) {
      updateData.trialEndsAt = new Date(0); // expired
      updateData.plan = "FREE";
      updateData.stripeSubscriptionId = null;
    } else {
      updateData.trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000);
      updateData.plan = "MAX";
      // Clear subscription so syncPlanFromStripe treats this as a trial user
      updateData.stripeSubscriptionId = null;
    }
  }

  // ULTRA → non-ULTRA is a fail-closed trigger. In the SAME transaction as the
  // plan write, backfill this creator's legacy drive-watch folders so a
  // `folderId` that may still point at the ULTRA RAW inbox can never be
  // auto-imported (and published, unedited) once `isUltra` flips false. The
  // plan write and the folder backfill MUST be atomic — a user must never be
  // left non-ULTRA with unremediated folders. `updateData.plan` captures BOTH
  // the explicit `plan` path and the `trialDays` path (which writes plan
  // "MAX"/"FREE"); the schema forbids sending both at once.
  const demotedFromUltra =
    user.plan === "ULTRA" &&
    typeof updateData.plan === "string" &&
    updateData.plan !== "ULTRA";

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: updateData,
    });
    if (demotedFromUltra) {
      await demoteUltraDriveFolders(tx, userId);
    }
  });

  if (plan !== undefined) {
    console.log(`[Admin] Set user ${userId} plan to ${plan}`);
  }
  if (adminRole !== undefined) {
    console.log(`[Admin] Set user ${userId} adminRole to ${adminRole}`);
  }
  if (emailOnOpsAlerts !== undefined) {
    console.log(`[Admin] Set user ${userId} emailOnOpsAlerts to ${emailOnOpsAlerts}`);
  }
  if (onboardingCompleted !== undefined) {
    console.log(`[Admin] Set user ${userId} onboardingCompleted to ${onboardingCompleted}`);
  }

  return NextResponse.json({ success: true, plan, adminRole, emailOnOpsAlerts, onboardingCompleted });
}

export const PATCH = withJsonErrorBoundary("admin PATCH", patchHandler);
