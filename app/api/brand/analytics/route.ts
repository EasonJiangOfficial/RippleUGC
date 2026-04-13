/**
 * GET /api/brand/analytics — aggregated analytics for brand campaigns
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 }
    );
  }

  const url = new URL(req.url);
  const campaignId = url.searchParams.get("campaignId");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  const campaignWhere = campaignId
    ? { id: campaignId, brandId: userId! }
    : { brandId: userId! };

  const campaigns = await prisma.campaign.findMany({
    where: campaignWhere,
    select: { id: true },
  });

  const campaignIds = campaigns.map((c) => c.id);

  if (campaignIds.length === 0) {
    return NextResponse.json({
      viewsOverTime: [],
      topVideos: [],
      platformSplit: { instagram: 0, tiktok: 0 },
      creatorCount: 0,
      totalViews: 0,
      totalVideos: 0,
    });
  }

  const dateFilter: { gte?: Date; lte?: Date } = {};
  if (from) dateFilter.gte = new Date(from);
  if (to) dateFilter.lte = new Date(to);

  // Get published post targets with views
  const targets = await prisma.postTarget.findMany({
    where: {
      scheduledPost: {
        campaignId: { in: campaignIds },
        status: "PUBLISHED",
      },
      status: "PUBLISHED",
      ...(from || to ? { publishedAt: dateFilter } : {}),
    },
    select: {
      id: true,
      viewCount: true,
      publishedAt: true,
      connectedAccount: {
        select: {
          platform: true,
          username: true,
        },
      },
      scheduledPost: {
        select: {
          id: true,
          video: {
            select: { thumbnailPath: true },
          },
        },
      },
    },
  });

  // Views over time (daily aggregation)
  const viewsByDate = new Map<string, number>();
  for (const t of targets) {
    if (t.publishedAt) {
      const dateKey = t.publishedAt.toISOString().slice(0, 10);
      viewsByDate.set(dateKey, (viewsByDate.get(dateKey) ?? 0) + (t.viewCount ?? 0));
    }
  }

  const viewsOverTime = [...viewsByDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, views]) => ({ date, views }));

  // Top 10 videos by view count
  const topVideos = [...targets]
    .sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0))
    .slice(0, 10)
    .map((t) => ({
      postId: t.scheduledPost.id,
      creatorName: t.connectedAccount.username,
      thumbnail: t.scheduledPost.video?.thumbnailPath ?? "",
      views: t.viewCount ?? 0,
      platform: t.connectedAccount.platform.toLowerCase(),
    }));

  // Platform split — count unique accounts by platform
  const accountsByPlatform = await prisma.connectedAccount.groupBy({
    by: ["platform"],
    where: {
      campaignId: { in: campaignIds },
      disconnectedAt: null,
    },
    _count: true,
  });

  const platformSplit = {
    instagram: accountsByPlatform.find((a) => a.platform === "INSTAGRAM")?._count ?? 0,
    tiktok: accountsByPlatform.find((a) => a.platform === "TIKTOK")?._count ?? 0,
  };

  // Creator count
  const creatorCount = await prisma.campaign.findMany({
    where: { brandId: userId!, id: campaignId ? campaignId : undefined },
    select: { userId: true },
    distinct: ["userId"],
  });

  const totalViews = targets.reduce((sum, t) => sum + (t.viewCount ?? 0), 0);
  const totalVideos = targets.length;

  return NextResponse.json({
    viewsOverTime,
    topVideos,
    platformSplit,
    creatorCount: creatorCount.length,
    totalViews,
    totalVideos,
  });
}
