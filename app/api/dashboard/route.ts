/**
 * GET /api/dashboard
 * Returns comprehensive dashboard metrics including platform post stats.
 *
 * POST /api/dashboard
 * Triggers a view count refresh (rate-limited: FREE 3/day, PRO 10/day).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";
import { getSiteSettings } from "@/lib/site-settings";
import { matchQueue } from "@/lib/queue";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

dayjs.extend(utc);

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Demo mode: return fake data for screenshots (add ?demo=true to URL)
  const url = new URL(_req.url);
  if (url.searchParams.get("demo") === "true") {
    return NextResponse.json({
      scheduledCount: 12,
      publishedToday: 4,
      publishedThisWeek: 23,
      failedTotal: 1,
      totalPosted: 847,
      totalViews: 2_483_219,
      totalLikes: 187_432,
      totalComments: 24_891,
      platformPostCount: 847,
      totalEarnings: 18_725,
      instagramViews: 1_341_892,
      tiktokViews: 1_141_327,
      refreshCount: 2,
      maxRefreshes: 10,
      canRefresh: true,
      recentPosts: [
        { id: "demo-1", description: "Morning routine for finals week 📚", status: "PUBLISHED", scheduledAt: dayjs().subtract(2, "hour").toISOString(), campaign: { id: "c1", name: "Study Content", color: "#6366f1" }, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "studywithjess" }, status: "PUBLISHED", viewCount: 45_230 }], video: { id: "v1", filename: "morning-routine.mp4" } },
        { id: "demo-2", description: "Best note-taking app for 2026 🔥", status: "PUBLISHED", scheduledAt: dayjs().subtract(5, "hour").toISOString(), campaign: { id: "c1", name: "Study Content", color: "#6366f1" }, targets: [{ connectedAccount: { platform: "TIKTOK", username: "studyjess" }, status: "PUBLISHED", viewCount: 128_400 }], video: { id: "v2", filename: "note-taking-app.mp4" } },
        { id: "demo-3", description: "How I organize my semester schedule ✨", status: "SCHEDULED", scheduledAt: dayjs().add(3, "hour").toISOString(), campaign: { id: "c2", name: "Productivity", color: "#10b981" }, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "studywithjess" }, status: "SCHEDULED", viewCount: null }, { connectedAccount: { platform: "TIKTOK", username: "studyjess" }, status: "SCHEDULED", viewCount: null }], video: { id: "v3", filename: "semester-schedule.mp4" } },
        { id: "demo-4", description: "Study with me — 3 hour session 🎧", status: "PUBLISHED", scheduledAt: dayjs().subtract(1, "day").toISOString(), campaign: { id: "c1", name: "Study Content", color: "#6366f1" }, targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "studywithjess" }, status: "PUBLISHED", viewCount: 89_100 }], video: { id: "v4", filename: "study-with-me.mp4" } },
        { id: "demo-5", description: "5 apps every student needs 📱", status: "PUBLISHED", scheduledAt: dayjs().subtract(1, "day").toISOString(), campaign: { id: "c2", name: "Productivity", color: "#10b981" }, targets: [{ connectedAccount: { platform: "TIKTOK", username: "studyjess" }, status: "PUBLISHED", viewCount: 234_500 }], video: { id: "v5", filename: "student-apps.mp4" } },
      ],
      campaigns: [
        { id: "c1", name: "Study Content", color: "#6366f1", connectedAccounts: [{ id: "a1", platform: "INSTAGRAM", username: "studywithjess" }, { id: "a2", platform: "TIKTOK", username: "studyjess" }], _count: { scheduledPosts: 5 } },
        { id: "c2", name: "Productivity", color: "#10b981", connectedAccounts: [{ id: "a3", platform: "INSTAGRAM", username: "productivityjess" }, { id: "a4", platform: "TIKTOK", username: "studyjess" }], _count: { scheduledPosts: 4 } },
        { id: "c3", name: "Campus Life", color: "#f59e0b", connectedAccounts: [{ id: "a5", platform: "TIKTOK", username: "studyjess" }], _count: { scheduledPosts: 3 } },
      ],
    });
  }

  try {
  const todayStart = dayjs.utc().startOf("day").toDate();
  const todayEnd = dayjs.utc().endOf("day").toDate();
  const weekStart = dayjs.utc().subtract(7, "day").startOf("day").toDate();

  const [
    user,
    scheduledCount,
    publishedToday,
    publishedThisWeek,
    failedTotal,
    totalPosted,
    recentPosts,
    campaigns,
    platformPostStats,
    uniqueVideoCounts,
    viewsByPlatform,
    revenueData,
  ] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId! },
      select: {
        plan: true,
        dashboardRefreshCount: true,
        dashboardRefreshDate: true,
      },
    }),

    prisma.scheduledPost.count({
      where: { userId: userId!, status: "SCHEDULED" },
    }),

    prisma.scheduledPost.count({
      where: {
        userId: userId!,
        status: "PUBLISHED",
        updatedAt: { gte: todayStart, lte: todayEnd },
      },
    }),

    prisma.scheduledPost.count({
      where: {
        userId: userId!,
        status: "PUBLISHED",
        updatedAt: { gte: weekStart },
      },
    }),

    prisma.scheduledPost.count({
      where: { userId: userId!, status: "FAILED" },
    }),

    prisma.scheduledPost.count({
      where: { userId: userId!, status: "PUBLISHED" },
    }),

    prisma.scheduledPost.findMany({
      where: { userId: userId! },
      orderBy: { scheduledAt: "desc" },
      take: 10,
      include: {
        video: { select: { id: true, filename: true } },
        campaign: { select: { id: true, name: true, color: true } },
        targets: {
          include: {
            connectedAccount: {
              select: { platform: true, username: true },
            },
          },
        },
      },
    }),

    prisma.campaign.findMany({
      where: { userId: userId! },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        color: true,
        connectedAccounts: {
          select: { id: true, platform: true, username: true },
        },
        _count: {
          select: {
            scheduledPosts: { where: { status: "SCHEDULED" } },
          },
        },
      },
    }),

    prisma.platformPost.aggregate({
      where: {
        connectedAccount: { userId: userId! },
      },
      _sum: {
        viewCount: true,
        likeCount: true,
        commentCount: true,
      },
      _count: true,
    }),

    // Count unique videos (UnifiedVideo groups count as 1, ungrouped posts count as 1 each)
    Promise.all([
      prisma.unifiedVideo.count({
        where: { userId: userId! },
      }),
      prisma.platformPost.count({
        where: {
          connectedAccount: { userId: userId! },
          unifiedVideoLink: null, // posts NOT grouped into a UnifiedVideo
        },
      }),
    ]),

    prisma.platformPost.groupBy({
      by: ["platform"],
      where: {
        connectedAccount: { userId: userId! },
      },
      _sum: { viewCount: true },
    }),

    prisma.campaign.findMany({
      where: {
        userId: userId!,
        paymentPerVideo: { not: null },
      },
      select: {
        id: true,
        name: true,
        paymentPerVideo: true,
        viewBonuses: true,
        _count: {
          select: {
            scheduledPosts: { where: { status: "PUBLISHED" } },
          },
        },
      },
    }),
  ]);

  // Calculate refresh limits
  const siteSettings = await getSiteSettings();
  const plan = (user?.plan ?? "FREE") as "FREE" | "PRO";
  const maxRefreshes = plan === "PRO" ? siteSettings.maxProRefreshes : siteSettings.maxFreeRefreshes;
  const isToday =
    user?.dashboardRefreshDate &&
    dayjs.utc(user.dashboardRefreshDate).isSame(dayjs.utc(), "day");
  const refreshCount = isToday ? (user?.dashboardRefreshCount ?? 0) : 0;

  // Calculate total earnings
  let totalEarnings = 0;
  for (const campaign of revenueData) {
    const publishedCount = campaign._count.scheduledPosts;
    const basePay = campaign.paymentPerVideo ?? 0;
    totalEarnings += publishedCount * basePay;
  }

  // Views by platform
  const viewsMap: Record<string, number> = {};
  for (const row of viewsByPlatform) {
    viewsMap[row.platform] = row._sum.viewCount ?? 0;
  }

  // Unique video count: grouped videos (UnifiedVideo) + ungrouped platform posts
  const [groupedVideoCount, ungroupedPostCount] = uniqueVideoCounts;
  const uniqueVideoCount = groupedVideoCount + ungroupedPostCount;

  return NextResponse.json({
    scheduledCount,
    publishedToday,
    publishedThisWeek,
    failedTotal,
    totalPosted: uniqueVideoCount, // unique videos across all synced accounts (deduplicated)
    totalViews: platformPostStats._sum.viewCount ?? 0,
    totalLikes: platformPostStats._sum.likeCount ?? 0,
    totalComments: platformPostStats._sum.commentCount ?? 0,
    platformPostCount: uniqueVideoCount, // unique videos, not per-platform duplicates
    totalEarnings,
    instagramViews: viewsMap["INSTAGRAM"] ?? 0,
    tiktokViews: viewsMap["TIKTOK"] ?? 0,
    refreshCount,
    maxRefreshes,
    canRefresh: refreshCount < maxRefreshes,
    recentPosts,
    campaigns,
  });
  } catch (err) {
    console.error("Dashboard GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/dashboard — Refresh view counts for all connected accounts.
 */
export async function POST(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      plan: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const settings = await getSiteSettings();
  const plan = user.plan as "FREE" | "PRO";
  const maxRefreshes = plan === "PRO" ? settings.maxProRefreshes : settings.maxFreeRefreshes;
  const isToday =
    user.dashboardRefreshDate &&
    dayjs.utc(user.dashboardRefreshDate).isSame(dayjs.utc(), "day");
  const currentCount = isToday ? user.dashboardRefreshCount : 0;

  if (currentCount >= maxRefreshes) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          plan === "FREE" ? "Upgrade to Pro for 10 daily refreshes." : ""
        }`,
        refreshCount: currentCount,
        maxRefreshes,
      },
      { status: 429 }
    );
  }

  await prisma.user.update({
    where: { id: userId! },
    data: {
      dashboardRefreshCount: isToday ? { increment: 1 } : 1,
      dashboardRefreshDate: new Date(),
    },
  });

  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: userId! },
    select: { id: true, platform: true, platformUserId: true, accessToken: true },
  });

  let totalSynced = 0;

  for (const account of accounts) {
    try {
      const token = decrypt(account.accessToken);
      if (account.platform === "INSTAGRAM") {
        const result = await syncInstagramPosts(account.id, account.platformUserId, token, settings.viewFreezeDays);
        totalSynced += result.synced;
      } else if (account.platform === "TIKTOK") {
        const result = await syncTikTokPosts(account.id, token, settings.viewFreezeDays);
        totalSynced += result.synced;
      }
    } catch (err) {
      console.error(`[Dashboard Refresh] Error syncing account ${account.id}:`, err);
    }
  }

  // Trigger thumbnail matching to group cross-platform videos
  await matchQueue.add(
    "match-videos",
    { userId: userId!, force: false },
    { jobId: `match-${userId}-${Date.now()}` }
  );

  return NextResponse.json({
    updated: totalSynced,
    refreshCount: currentCount + 1,
    maxRefreshes,
  });
}
