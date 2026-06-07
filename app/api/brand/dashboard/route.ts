/**
 * GET /api/brand/dashboard
 * Returns aggregated brand dashboard metrics:
 * - Creator counts, video stats, view totals, payment summaries
 * - Recent creator activity feed
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import {
  aggregateMemberViewStats,
  memberViewsByDay,
} from "@/lib/brand-view-stats";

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

interface TimeSeriesPoint {
  date: string; // YYYY-MM-DD
  views: number;
  videos: number;
  engagements: number;
  paymentCount: number;
  paymentAmount: number;
}

function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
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

  const ninetyDaysAgo = new Date();
  ninetyDaysAgo.setUTCHours(0, 0, 0, 0);
  ninetyDaysAgo.setUTCDate(ninetyDaysAgo.getUTCDate() - 89);

  // Run all aggregation queries in parallel
  const [
    brandMembers,
    publishedPostCount,
    viewAggregation,
    spentPayments,
    pendingPaymentAgg,
    recentPublishedPosts,
    creatorPostStats,
    allPayments,
    // Time-series sources (last 90 days)
    publishedPostsForSeries,
    publishedTargetsForSeries,
    paymentsForSeries,
    engagementsForSeries,
  ] = await Promise.all([
    // 1. Every creator who has joined this brand's program (even if they
    //    haven't posted yet) — source of truth for the Creator Performance table
    prisma.brandMembership.findMany({
      where: { brandId: userId! },
      select: {
        creatorId: true,
        creator: { select: { id: true, name: true, email: true } },
      },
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

    // 9. Published posts (last 90d) — one row per video posted, keyed by updatedAt
    prisma.scheduledPost.findMany({
      where: {
        campaignId: { in: campaignIds },
        status: "PUBLISHED",
        updatedAt: { gte: ninetyDaysAgo },
      },
      select: { updatedAt: true },
    }),

    // 10. Published targets (last 90d) with view counts — for views-over-time
    prisma.postTarget.findMany({
      where: {
        scheduledPost: {
          campaignId: { in: campaignIds },
          status: "PUBLISHED",
        },
        status: "PUBLISHED",
        publishedAt: { gte: ninetyDaysAgo, not: null },
      },
      select: { publishedAt: true, viewCount: true },
    }),

    // 11. Payments (last 90d) — count + amount-over-time, SENT/CONFIRMED only
    prisma.payment.findMany({
      where: {
        brandId: userId!,
        campaignId: { in: campaignIds },
        status: { in: ["SENT", "CONFIRMED"] },
        sentAt: { gte: ninetyDaysAgo, not: null },
      },
      select: { sentAt: true, amount: true },
    }),

    // 12. Engagements (last 90d) — post comments are our proxy for brand/creator engagement
    prisma.postComment.findMany({
      where: {
        createdAt: { gte: ninetyDaysAgo },
        scheduledPost: { campaignId: { in: campaignIds } },
      },
      select: { createdAt: true },
    }),
  ]);

  // View/video metrics come from PlatformPost (the real metrics store), not
  // PostTarget.viewCount (vestigial/empty). Aggregate across each member's
  // connected accounts — see lib/brand-view-stats.ts.
  const memberCreatorIds = brandMembers.map((m) => m.creatorId);
  const [viewStats, viewsByDay] = await Promise.all([
    aggregateMemberViewStats(memberCreatorIds),
    memberViewsByDay(memberCreatorIds, ninetyDaysAgo),
  ]);
  // Superseded by PlatformPost-sourced aggregates above (kept queries are now
  // unused for view/video totals; payments + cadence still use their sources).
  void viewAggregation;
  void creatorPostStats;
  void publishedPostCount;
  void publishedTargetsForSeries;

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

  // Build creator performance table — seed from BrandMembership so freshly
  // joined creators appear even before they've posted anything.
  const creatorMap = new Map<
    string,
    { name: string; videosPosted: number; totalViews: number }
  >();

  for (const m of brandMembers) {
    const s = viewStats.byCreator.get(m.creatorId);
    creatorMap.set(m.creatorId, {
      name: m.creator.name ?? m.creator.email ?? "Unknown Creator",
      videosPosted: s?.videosPosted ?? 0,
      totalViews: s?.totalViews ?? 0,
    });
  }

  // Build payment breakdown per creator. payment.amount is a Decimal money
  // column (audit P1-8) — accumulate with Decimal arithmetic, serialize once.
  const creatorPaymentMap = new Map<
    string,
    { paid: Prisma.Decimal; pending: Prisma.Decimal }
  >();
  for (const payment of allPayments) {
    const existing = creatorPaymentMap.get(payment.creatorId) ?? {
      paid: new Prisma.Decimal(0),
      pending: new Prisma.Decimal(0),
    };
    if (payment.status === "SENT" || payment.status === "CONFIRMED") {
      creatorPaymentMap.set(payment.creatorId, {
        ...existing,
        paid: existing.paid.plus(payment.amount),
      });
    } else if (
      payment.status === "PENDING" ||
      payment.status === "APPROVED"
    ) {
      creatorPaymentMap.set(payment.creatorId, {
        ...existing,
        pending: existing.pending.plus(payment.amount),
      });
    }
  }

  const creatorPerformance: CreatorPerformance[] = Array.from(
    creatorMap.entries()
  ).map(([creatorId, stats]) => {
    const payments = creatorPaymentMap.get(creatorId) ?? {
      paid: new Prisma.Decimal(0),
      pending: new Prisma.Decimal(0),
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
      totalEarnings: toNum(payments.paid.plus(payments.pending)),
      pendingPayment: toNum(payments.pending),
      paidAmount: toNum(payments.paid),
    };
  });

  // Sort by total views descending
  creatorPerformance.sort((a, b) => b.totalViews - a.totalViews);

  // ── Build time-series (last 90 days) ─────────────────────────────────────
  // Seed every day in the window with zeros so the chart renders a continuous
  // x-axis even when some days have no activity.
  const seriesMap = new Map<string, TimeSeriesPoint>();
  const now = new Date();
  const cursor = new Date(ninetyDaysAgo);
  while (cursor <= now) {
    const key = toDateKey(cursor);
    seriesMap.set(key, {
      date: key,
      views: 0,
      videos: 0,
      engagements: 0,
      paymentCount: 0,
      paymentAmount: 0,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  // Bucket video publishes (one scheduledPost = one video)
  for (const p of publishedPostsForSeries) {
    const key = toDateKey(p.updatedAt);
    const point = seriesMap.get(key);
    if (point) point.videos += 1;
  }

  // Bucket views from PlatformPost (the real metrics store), keyed by post day.
  for (const [key, views] of viewsByDay) {
    const point = seriesMap.get(key);
    if (point) point.views += views;
  }

  // Bucket payments. p.amount is a Decimal money column (audit P1-8) —
  // accumulate each day's total with Decimal arithmetic in a side map, then
  // serialize to a plain number once when finalising the series.
  const paymentAmountByDay = new Map<string, Prisma.Decimal>();
  for (const p of paymentsForSeries) {
    if (!p.sentAt) continue;
    const key = toDateKey(p.sentAt);
    const point = seriesMap.get(key);
    if (point) {
      point.paymentCount += 1;
      paymentAmountByDay.set(
        key,
        (paymentAmountByDay.get(key) ?? new Prisma.Decimal(0)).plus(p.amount),
      );
    }
  }
  for (const [key, total] of paymentAmountByDay) {
    const point = seriesMap.get(key);
    if (point) point.paymentAmount = toNum(total);
  }

  // Bucket engagements (post comments as a proxy)
  for (const e of engagementsForSeries) {
    const key = toDateKey(e.createdAt);
    const point = seriesMap.get(key);
    if (point) point.engagements += 1;
  }

  const timeSeries: TimeSeriesPoint[] = Array.from(seriesMap.values());

  return NextResponse.json({
    brandName: user.brandName ?? user.name ?? "Brand",
    totalCreators: brandMembers.length,
    totalVideosPosted: viewStats.totalVideos,
    totalViews: viewStats.totalViews,
    totalSpent: toNum(spentPayments._sum.amount),
    pendingPayments: toNum(pendingPaymentAgg._sum.amount),
    campaignCount: brandCampaigns.length,
    creatorPerformance,
    recentActivity,
    timeSeries,
  });
}
