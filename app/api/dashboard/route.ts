/**
 * GET /api/dashboard
 * Returns comprehensive dashboard metrics including platform post stats.
 *
 * POST /api/dashboard
 * Triggers a view count refresh (rate-limited: FREE 1/day, PRO 10/day).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { syncPostsForAccount } from "@/lib/providers";
import { getSiteSettings } from "@/lib/site-settings";
import { matchQueue } from "@/lib/queue";
import { matchByCaption } from "@/lib/matching/caption-match";
import { generateHashes } from "@/lib/matching/hash";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { getPublicUrl } from "@/lib/storage";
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
      youtubeViews: 0,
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
        video: { select: { id: true, filename: true, storagePath: true, thumbnailPath: true } },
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
        // Ignore posts whose ConnectedAccount has been disconnected.
        // Disconnect is a soft delete (sets disconnectedAt) and the
        // child PlatformPost rows persist for re-connect resync, but
        // they shouldn't leak into the dashboard's "your posts" totals.
        connectedAccount: { userId: userId!, disconnectedAt: null },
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
          connectedAccount: { userId: userId!, disconnectedAt: null },
          unifiedVideoLink: null, // posts NOT grouped into a UnifiedVideo
        },
      }),
    ]),

    prisma.platformPost.groupBy({
      by: ["platform"],
      where: {
        connectedAccount: { userId: userId!, disconnectedAt: null },
      },
      _sum: { viewCount: true },
    }),

    // Revenue: campaigns with payment config + their connected account IDs
    prisma.campaign.findMany({
      where: {
        userId: userId!,
        paymentPerVideo: { not: null },
      },
      select: {
        id: true,
        name: true,
        paymentPerVideo: true,
        basePayMinViews: true,
        viewBonuses: true,
        viewBonusMode: true,
        connectedAccounts: { select: { id: true } },
      },
    }),
  ]);

  // Calculate refresh limits
  const siteSettings = await getSiteSettings();
  const plan = (user?.plan ?? "FREE") as string;
  const maxRefreshes = (plan === "PRO" || plan === "ADMIN") ? siteSettings.maxProRefreshes : siteSettings.maxFreeRefreshes;
  const isToday =
    user?.dashboardRefreshDate &&
    dayjs.utc(user.dashboardRefreshDate).isSame(dayjs.utc(), "day");
  const refreshCount = isToday ? (user?.dashboardRefreshCount ?? 0) : 0;

  // Calculate total earnings using PlatformPost (same as finances page)
  // Build accountId → campaign payment config map
  const accountToCampaign = new Map<string, {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonuses: { views: number; bonus: number }[];
    viewBonusMode: string;
  }>();
  for (const campaign of revenueData) {
    const bonuses = (campaign.viewBonuses as { views: number; bonus: number }[] | null) ?? [];
    for (const acc of campaign.connectedAccounts) {
      accountToCampaign.set(acc.id, {
        // paymentPerVideo is a Decimal money column — collapse at the boundary.
        paymentPerVideo: toNum(campaign.paymentPerVideo),
        basePayMinViews: campaign.basePayMinViews,
        viewBonuses: bonuses,
        viewBonusMode: (campaign.viewBonusMode as string) ?? "REPLACE",
      });
    }
  }

  let totalEarnings = 0;
  const earningsAccountIds = [...accountToCampaign.keys()];
  if (earningsAccountIds.length > 0) {
    // Query actual synced PlatformPosts (real posted videos with real view counts).
    // Also filter out posts from disconnected accounts so they don't inflate
    // earnings totals after a user disconnects.
    const platformPosts = await prisma.platformPost.findMany({
      where: {
        connectedAccountId: { in: earningsAccountIds },
        connectedAccount: { disconnectedAt: null },
        mediaType: { in: ["VIDEO", "REELS", "REEL"] },
        excludeFromEarnings: false,
      },
      select: {
        viewCount: true,
        connectedAccountId: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    });

    // Group by unified video (deduplicate cross-platform), or standalone
    const groupedByUnified = new Map<string, number[]>();
    const standalone: { viewCount: number; accountId: string }[] = [];

    for (const post of platformPosts) {
      const uvId = post.unifiedVideoLink?.unifiedVideoId;
      if (uvId) {
        const views = groupedByUnified.get(uvId) ?? [];
        views.push(post.viewCount);
        groupedByUnified.set(uvId, views);
      } else {
        standalone.push({ viewCount: post.viewCount, accountId: post.connectedAccountId });
      }
    }

    // Calculate earnings for grouped videos (use first account's campaign)
    for (const [, views] of groupedByUnified) {
      // Use the first matching account's campaign config
      const firstPost = platformPosts.find((p) => p.unifiedVideoLink?.unifiedVideoId);
      if (!firstPost) continue;
      const config = accountToCampaign.get(firstPost.connectedAccountId);
      if (!config) continue;

      const bestViews = Math.max(0, ...views);
      const basePay = config.basePayMinViews > 0 && bestViews < config.basePayMinViews ? 0 : config.paymentPerVideo;
      let bonus = 0;
      if (bestViews > 0 && config.viewBonuses.length > 0) {
        const sorted = [...config.viewBonuses].sort((a, b) => a.views - b.views);
        for (const tier of sorted) {
          if (bestViews >= tier.views) bonus = tier.bonus;
        }
      }
      totalEarnings += bonus > 0
        ? (config.viewBonusMode === "ADD" ? basePay + bonus : Math.max(basePay, bonus))
        : basePay;
    }

    // Calculate earnings for standalone videos
    for (const post of standalone) {
      const config = accountToCampaign.get(post.accountId);
      if (!config) continue;

      const basePay = config.basePayMinViews > 0 && post.viewCount < config.basePayMinViews ? 0 : config.paymentPerVideo;
      let bonus = 0;
      if (post.viewCount > 0 && config.viewBonuses.length > 0) {
        const sorted = [...config.viewBonuses].sort((a, b) => a.views - b.views);
        for (const tier of sorted) {
          if (post.viewCount >= tier.views) bonus = tier.bonus;
        }
      }
      totalEarnings += bonus > 0
        ? (config.viewBonusMode === "ADD" ? basePay + bonus : Math.max(basePay, bonus))
        : basePay;
    }
  }

  // Views by platform
  const viewsMap: Record<string, number> = {};
  for (const row of viewsByPlatform) {
    viewsMap[row.platform] = row._sum.viewCount ?? 0;
  }

  // Unique video count: grouped videos (UnifiedVideo) + ungrouped platform posts
  const [groupedVideoCount, ungroupedPostCount] = uniqueVideoCounts;
  const uniqueVideoCount = groupedVideoCount + ungroupedPostCount;

  // Build thumbnail URLs for recent posts (same as campaign route)
  const recentPostsWithThumbnails = recentPosts.map((post) => {
    // Only use thumbnailPath (JPEG) — never fall back to storagePath (.mp4)
    // because <img src="...mp4"> doesn't work. Videos without thumbnails show an icon.
    const thumbnailUrl = post.video?.thumbnailPath
      ? getPublicUrl(post.video.thumbnailPath)
      : null;
    return {
      ...post,
      video: post.video
        ? { id: post.video.id, filename: post.video.filename, thumbnailUrl }
        : post.video,
    };
  });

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
    youtubeViews: viewsMap["YOUTUBE"] ?? 0,
    refreshCount,
    maxRefreshes,
    canRefresh: plan === "ADMIN" || refreshCount < maxRefreshes,
    plan,
    recentPosts: recentPostsWithThumbnails,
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
  const plan = user.plan as string;
  const maxRefreshes = (plan === "PRO" || plan === "ADMIN") ? settings.maxProRefreshes : settings.maxFreeRefreshes;
  const isToday =
    user.dashboardRefreshDate &&
    dayjs.utc(user.dashboardRefreshDate).isSame(dayjs.utc(), "day");
  const currentCount = isToday ? user.dashboardRefreshCount : 0;

  if (plan !== "ADMIN" && currentCount >= maxRefreshes) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          plan === "FREE" ? "Upgrade to Pro for more daily refreshes." : ""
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

  // Full rows — syncPostsForAccount needs provider + providerAccountId in
  // addition to the legacy direct-API fields.
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: userId!, disconnectedAt: null },
  });

  let totalSynced = 0;

  for (const account of accounts) {
    try {
      if (account.platform === "INSTAGRAM" || account.platform === "TIKTOK") {
        const result = await syncPostsForAccount(account, {
          viewFreezeDays: settings.viewFreezeDays,
        });
        totalSynced += result.synced;
      }
    } catch (err) {
      console.error(`[Dashboard Refresh] Error syncing account ${account.id}:`, err);
    }
  }

  // Link posts from scheduled posts (these are known same-video pairs)
  try {
    await linkFromScheduledPosts(userId!);
  } catch (err) {
    console.error("[Dashboard Refresh] Scheduled post linking failed:", err);
  }

  // Trigger hash + caption matching for any new PlatformPost rows. The
  // worker's match-after-oauth job runs generateHashes + matchByHash;
  // hashes are cached on PlatformPostHash so it only processes posts
  // that don't yet have a hash (i.e. ones synced this refresh). Without
  // this, IG + TikTok copies of the same video remain unlinked and
  // metrics double-count.
  if (totalSynced > 0) {
    try {
      await matchQueue.add(
        "match-after-refresh",
        { userId: userId! },
        { jobId: `match-user-${userId}` },
      );
    } catch (err) {
      console.error("[Dashboard Refresh] match enqueue failed:", err);
    }
  }

  return NextResponse.json({
    updated: totalSynced,
    refreshCount: currentCount + 1,
    maxRefreshes,
  });
}
