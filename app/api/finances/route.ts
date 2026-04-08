/**
 * GET /api/finances — earnings data for the authenticated user
 *
 * Calculates earnings from ALL synced PlatformPosts on connected accounts
 * linked to campaigns with payment settings. Videos matched across platforms
 * (via UnifiedVideo) are grouped so combined views determine the bonus tier.
 *
 * Returns:
 *   - summary: totalEarned, thisMonth, avgPerVideo, totalVideos
 *   - earnings: per-video breakdown with campaign, views, base pay, bonus
 *   - campaigns: list of campaigns with payment info (for filters)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";

interface ViewBonus {
  views: number;
  bonus: number;
}

/**
 * Calculate earnings for a video (or unified group of videos).
 * Uses the HIGHEST single-platform view count for tier matching.
 * View bonus tiers REPLACE base pay (highest matching tier wins).
 */
function calculateEarnings(
  basePay: number,
  perPlatformViews: number[],
  viewBonuses: ViewBonus[],
  bonusMode: string = "REPLACE",
  basePayMinViews: number = 0
): { base: number; bonus: number; total: number; tier: string | null } {
  const bestViews = Math.max(0, ...perPlatformViews);

  // Base pay requires minimum views (0 = no minimum)
  const base = basePayMinViews > 0 && bestViews < basePayMinViews ? 0 : basePay;

  if (!bestViews || viewBonuses.length === 0) {
    return { base, bonus: 0, total: base, tier: null };
  }

  const sorted = [...viewBonuses].sort((a, b) => a.views - b.views);
  let matchedTier: ViewBonus | null = null;
  for (const tier of sorted) {
    if (bestViews >= tier.views) {
      matchedTier = tier;
    }
  }

  if (!matchedTier) {
    return { base, bonus: 0, total: base, tier: null };
  }

  const bonus = matchedTier.bonus;
  const total = bonusMode === "ADD" ? base + bonus : Math.max(base, bonus);
  return {
    base,
    bonus,
    total,
    tier: `${(matchedTier.views / 1000).toFixed(0)}K+`,
  };
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignFilter = searchParams.get("campaignId");
  const startDate = searchParams.get("start");
  const endDate = searchParams.get("end");

  if (startDate && isNaN(new Date(startDate).getTime())) {
    return NextResponse.json({ error: "Invalid start date" }, { status: 400 });
  }
  if (endDate && isNaN(new Date(endDate).getTime())) {
    return NextResponse.json({ error: "Invalid end date" }, { status: 400 });
  }

  // Get all campaigns with payment settings for this user
  const campaigns = await prisma.campaign.findMany({
    where: {
      userId: userId!,
      ...(campaignFilter ? { id: campaignFilter } : {}),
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
    orderBy: { name: "asc" },
  });

  // Build a map of connectedAccountId → campaign (for payment lookup)
  const accountToCampaign = new Map<
    string,
    { id: string; name: string; paymentPerVideo: number | null; basePayMinViews: number; viewBonuses: ViewBonus[]; viewBonusMode: string }
  >();
  for (const c of campaigns) {
    const bonuses = (c.viewBonuses as ViewBonus[] | null) ?? [];
    for (const acc of c.connectedAccounts) {
      accountToCampaign.set(acc.id, {
        id: c.id,
        name: c.name,
        paymentPerVideo: c.paymentPerVideo,
        basePayMinViews: c.basePayMinViews,
        viewBonuses: bonuses,
        viewBonusMode: c.viewBonusMode,
      });
    }
  }

  const accountIds = [...accountToCampaign.keys()];
  if (accountIds.length === 0) {
    return NextResponse.json({
      summary: { totalEarned: 0, thisMonth: 0, avgPerVideo: 0, totalVideos: 0 },
      earnings: [],
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
    });
  }

  // Get ALL synced PlatformPosts for those accounts (these are the real posted videos)
  const allPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      // Only count video types (not images/carousels)
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      ...(startDate || endDate
        ? {
            postedAt: {
              ...(startDate ? { gte: new Date(startDate) } : {}),
              ...(endDate ? { lte: new Date(endDate) } : {}),
            },
          }
        : {}),
    },
    orderBy: { postedAt: "desc" },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      excludeFromEarnings: true,
      connectedAccountId: true,
      connectedAccount: {
        select: { platform: true, username: true },
      },
      unifiedVideoLink: {
        select: { unifiedVideoId: true },
      },
    },
  });

  // Group posts by UnifiedVideo (matched cross-platform) or standalone
  const groupedByUnified = new Map<string, typeof allPosts>();
  const standalonePosts: typeof allPosts = [];

  for (const post of allPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId) {
      const group = groupedByUnified.get(uvId) ?? [];
      group.push(post);
      groupedByUnified.set(uvId, group);
    } else {
      standalonePosts.push(post);
    }
  }

  // Build earnings rows — one per video (or unified group)
  const earnings: {
    id: string;
    description: string;
    postedAt: string;
    campaignId: string | null;
    campaignName: string;
    videoFilename: string;
    totalViews: number;
    basePay: number;
    bonus: number;
    totalEarned: number;
    excluded: boolean;
    tier: string | null;
    scheduledPostId: string | null;
    targets: {
      platform: string;
      username: string;
      viewCount: number | null;
      platformPostId: string | null;
    }[];
  }[] = [];

  // Process unified groups (cross-platform matched videos)
  for (const [uvId, posts] of groupedByUnified) {
    const totalViews = Math.max(...posts.map((p) => p.viewCount));
    const firstPost = posts[0];
    const campaign = accountToCampaign.get(firstPost.connectedAccountId);
    if (!campaign) continue;

    const basePay = campaign.paymentPerVideo ?? 0;
    if (basePay === 0 && campaign.viewBonuses.length === 0) continue;

    // Per-platform view totals for tier matching (use highest single platform)
    const perPlatformViews = posts.map((p) => p.viewCount);
    const earning = calculateEarnings(basePay, perPlatformViews, campaign.viewBonuses, campaign.viewBonusMode, campaign.basePayMinViews);

    const excluded = posts.some((p) => p.excludeFromEarnings);
    earnings.push({
      id: uvId,
      description: firstPost.caption ?? "Untitled video",
      postedAt: firstPost.postedAt.toISOString(),
      campaignId: campaign.id,
      campaignName: campaign.name,
      videoFilename: "",
      totalViews,
      basePay: earning.base,
      bonus: earning.bonus,
      totalEarned: excluded ? 0 : earning.total,
      excluded,
      tier: earning.tier,
      scheduledPostId: null,
      targets: posts.map((p) => ({
        platform: p.connectedAccount.platform,
        username: p.connectedAccount.username,
        viewCount: p.viewCount,
        platformPostId: p.platformPostId,
      })),
    });
  }

  // Process standalone posts (single-platform videos)
  for (const post of standalonePosts) {
    const campaign = accountToCampaign.get(post.connectedAccountId);
    if (!campaign) continue;

    const basePay = campaign.paymentPerVideo ?? 0;
    if (basePay === 0 && campaign.viewBonuses.length === 0) continue;

    const earning = calculateEarnings(basePay, [post.viewCount], campaign.viewBonuses, campaign.viewBonusMode, campaign.basePayMinViews);

    earnings.push({
      id: post.id,
      description: post.caption ?? "Untitled video",
      postedAt: post.postedAt.toISOString(),
      campaignId: campaign.id,
      campaignName: campaign.name,
      videoFilename: "",
      totalViews: post.viewCount,
      basePay: earning.base,
      bonus: earning.bonus,
      totalEarned: post.excludeFromEarnings ? 0 : earning.total,
      excluded: post.excludeFromEarnings,
      tier: earning.tier,
      scheduledPostId: null,
      targets: [
        {
          platform: post.connectedAccount.platform,
          username: post.connectedAccount.username,
          viewCount: post.viewCount,
          platformPostId: post.platformPostId,
        },
      ],
    });
  }

  // Look up scheduledPostId for each earning via PostTarget
  const postTargets = await prisma.postTarget.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      platformPostId: { not: null },
    },
    select: {
      connectedAccountId: true,
      platformPostId: true,
      scheduledPostId: true,
    },
  });

  // Build lookup: "connectedAccountId:platformPostId" → scheduledPostId
  const targetToScheduledPost = new Map<string, string>();
  for (const t of postTargets) {
    if (t.platformPostId) {
      targetToScheduledPost.set(`${t.connectedAccountId}:${t.platformPostId}`, t.scheduledPostId);
    }
  }

  // Attach scheduledPostId to each earning row
  for (const earning of earnings) {
    for (const target of earning.targets) {
      const matchingPost = allPosts.find(
        (p) => p.platformPostId === target.platformPostId && p.connectedAccount.platform === target.platform
      );
      if (matchingPost) {
        const key = `${matchingPost.connectedAccountId}:${matchingPost.platformPostId}`;
        const spId = targetToScheduledPost.get(key);
        if (spId) {
          earning.scheduledPostId = spId;
          break;
        }
      }
    }
  }

  // Sort by postedAt desc
  earnings.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
  );

  // Summary calculations
  const totalEarned = earnings.reduce((s, e) => s + e.totalEarned, 0);
  const thisMonthStart = dayjs().startOf("month").toDate();
  const thisMonth = earnings
    .filter((e) => new Date(e.postedAt) >= thisMonthStart)
    .reduce((s, e) => s + e.totalEarned, 0);
  const totalVideos = earnings.length;
  const avgPerVideo = totalVideos > 0 ? totalEarned / totalVideos : 0;

  return NextResponse.json({
    summary: { totalEarned, thisMonth, avgPerVideo, totalVideos },
    earnings,
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
  });
}
