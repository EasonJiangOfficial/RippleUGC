/**
 * GET /api/brand/dashboard
 * Returns aggregated brand dashboard metrics:
 * - Creator counts, video stats, view totals, payment summaries
 * - Recent creator activity feed
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

interface ViewBonusRule {
  views: number;
  bonus: number;
}

interface CreatorActivity {
  postId: string;
  creatorName: string;
  campaignName: string;
  views: number;
  publishedAt: string;
}

interface CreatorPerformance {
  creatorId: string;
  creatorName: string;
  videosPosted: number;
  totalViews: number;
  avgViews: number;
  totalEarnings: number;
  pendingPayment: number;
  paidAmount: number;
}

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Verify the user is a BRAND
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, brandName: true, name: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 }
    );
  }

  // Get all campaigns owned by this brand
  const brandCampaigns = await prisma.campaign.findMany({
    where: { brandId: userId! },
    select: { id: true, name: true, paymentPerVideo: true, viewBonuses: true },
  });

  const campaignIds = brandCampaigns.map((c) => c.id);

  if (campaignIds.length === 0) {
    return NextResponse.json({
      brandName: user.brandName ?? user.name ?? "Brand",
      totalCreators: 0,
      totalVideosPosted: 0,
      totalViews: 0,
      totalSpent: 0,
      pendingPayments: 0,
      campaignCount: 0,
      creatorPerformance: [],
      recentActivity: [],
    });
  }

  // Run all aggregation queries in parallel
  const [
    distinctCreators,
    publishedPostCount,
    viewAggregation,
    spentPayments,
    pendingPaymentAgg,
    recentPublishedPosts,
    creatorPostStats,
    allPayments,
  ] = await Promise.all([
    // 1. Total distinct creators across brand campaigns
    prisma.scheduledPost.findMany({
      where: { campaignId: { in: campaignIds } },
      select: { userId: true },
      distinct: ["userId"],
    }),

    // 2. Total videos posted (PUBLISHED status)
    prisma.scheduledPost.count({
      where: {
        campaignId: { in: campaignIds },
        status: "PUBLISHED",
      },
    }),

    // 3. Total views from PostTarget for published posts in brand campaigns
    prisma.postTarget.aggregate({
      where: {
        scheduledPost: {
          campaignId: { in: campaignIds },
          status: "PUBLISHED",
        },
      },
      _sum: { viewCount: true },
    }),

    // 4. Total spent (SENT or CONFIRMED payments)
    prisma.payment.aggregate({
      where: {
        brandId: userId!,
        campaignId: { in: campaignIds },
        status: { in: ["SENT", "CONFIRMED"] },
      },
      _sum: { amount: true },
    }),

    // 5. Pending payments (PENDING or APPROVED)
    prisma.payment.aggregate({
      where: {
        brandId: userId!,
        campaignId: { in: campaignIds },
        status: { in: ["PENDING", "APPROVED"] },
      },
      _sum: { amount: true },
    }),

    // 6. Recent creator activity: last 10 published posts
    prisma.scheduledPost.findMany({
      where: {
        campaignId: { in: campaignIds },
        status: "PUBLISHED",
      },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: {
        id: true,
        updatedAt: true,
        user: { select: { id: true, name: true } },
        campaign: { select: { name: true } },
        targets: {
          select: { viewCount: true },
        },
      },
    }),

    // 7. Creator-level stats: group posts by creator within brand campaigns
    prisma.scheduledPost.findMany({
      where: {
        campaignId: { in: campaignIds },
        status: "PUBLISHED",
      },
      select: {
        userId: true,
        user: { select: { id: true, name: true } },
        targets: { select: { viewCount: true } },
      },
    }),

    // 8. All payments for creator performance breakdown
    prisma.payment.findMany({
      where: {
        brandId: userId!,
        campaignId: { in: campaignIds },
      },
      select: {
        creatorId: true,
        amount: true,
        status: true,
      },
    }),
  ]);

  // Build recent activity list
  const recentActivity: CreatorActivity[] = recentPublishedPosts.map((post) => {
    const totalPostViews = post.targets.reduce(
      (sum, t) => sum + (t.viewCount ?? 0),
      0
    );
    return {
      postId: post.id,
      creatorName: post.user.name ?? "Unknown Creator",
      campaignName: post.campaign?.name ?? "Unknown Campaign",
      views: totalPostViews,
      publishedAt: post.updatedAt.toISOString(),
    };
  });

  // Build creator performance table
  const creatorMap = new Map<
    string,
    { name: string; videosPosted: number; totalViews: number }
  >();

  for (const post of creatorPostStats) {
    const existing = creatorMap.get(post.userId) ?? {
      name: post.user.name ?? "Unknown Creator",
      videosPosted: 0,
      totalViews: 0,
    };
    const postViews = post.targets.reduce(
      (sum, t) => sum + (t.viewCount ?? 0),
      0
    );
    creatorMap.set(post.userId, {
      name: existing.name,
      videosPosted: existing.videosPosted + 1,
      totalViews: existing.totalViews + postViews,
    });
  }

  // Build payment breakdown per creator
  const creatorPaymentMap = new Map<
    string,
    { paid: number; pending: number }
  >();
  for (const payment of allPayments) {
    const existing = creatorPaymentMap.get(payment.creatorId) ?? {
      paid: 0,
      pending: 0,
    };
    if (payment.status === "SENT" || payment.status === "CONFIRMED") {
      creatorPaymentMap.set(payment.creatorId, {
        ...existing,
        paid: existing.paid + payment.amount,
      });
    } else if (
      payment.status === "PENDING" ||
      payment.status === "APPROVED"
    ) {
      creatorPaymentMap.set(payment.creatorId, {
        ...existing,
        pending: existing.pending + payment.amount,
      });
    }
  }

  const creatorPerformance: CreatorPerformance[] = Array.from(
    creatorMap.entries()
  ).map(([creatorId, stats]) => {
    const payments = creatorPaymentMap.get(creatorId) ?? {
      paid: 0,
      pending: 0,
    };
    return {
      creatorId,
      creatorName: stats.name,
      videosPosted: stats.videosPosted,
      totalViews: stats.totalViews,
      avgViews:
        stats.videosPosted > 0
          ? Math.round(stats.totalViews / stats.videosPosted)
          : 0,
      totalEarnings: payments.paid + payments.pending,
      pendingPayment: payments.pending,
      paidAmount: payments.paid,
    };
  });

  // Sort by total views descending
  creatorPerformance.sort((a, b) => b.totalViews - a.totalViews);

  return NextResponse.json({
    brandName: user.brandName ?? user.name ?? "Brand",
    totalCreators: distinctCreators.length,
    totalVideosPosted: publishedPostCount,
    totalViews: viewAggregation._sum.viewCount ?? 0,
    totalSpent: spentPayments._sum.amount ?? 0,
    pendingPayments: pendingPaymentAgg._sum.amount ?? 0,
    campaignCount: brandCampaigns.length,
    creatorPerformance,
    recentActivity,
  });
}
