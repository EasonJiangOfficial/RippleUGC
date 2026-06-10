import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");
  if (!campaignId) {
    return NextResponse.json({ error: "campaignId is required" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json({ error: "Brand access required" }, { status: 403 });
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true },
  });

  if (!campaign || campaign.brandId !== userId!) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const posts = await prisma.scheduledPost.findMany({
    where: {
      campaignId,
      status: "PUBLISHED",
      // "Mark Irrelevant" (brand lens): a disowned video drops out of the
      // brand leaderboard's videoCount/views. The flag propagates to every
      // linked PlatformPost of the video, so "no target carries a flagged
      // platform post" excludes the whole video.
      targets: {
        none: { platformPost: { markedIrrelevantAt: { not: null } } },
      },
    },
    select: {
      userId: true,
      user: { select: { name: true, image: true } },
      targets: { select: { viewCount: true } },
    },
  });

  const creatorMap = new Map<
    string,
    { name: string | null; image: string | null; videoCount: number; totalViews: number }
  >();

  for (const post of posts) {
    const postViews = post.targets.reduce((sum, t) => sum + (t.viewCount ?? 0), 0);
    const existing = creatorMap.get(post.userId);

    if (existing) {
      creatorMap.set(post.userId, {
        ...existing,
        videoCount: existing.videoCount + 1,
        totalViews: existing.totalViews + postViews,
      });
    } else {
      creatorMap.set(post.userId, {
        name: post.user.name,
        image: post.user.image,
        videoCount: 1,
        totalViews: postViews,
      });
    }
  }

  const leaderboard = Array.from(creatorMap.entries())
    .map(([creatorId, stats]) => ({
      creatorId,
      ...stats,
    }))
    .sort((a, b) => b.totalViews - a.totalViews)
    .map((entry, index) => ({
      rank: index + 1,
      ...entry,
    }));

  return NextResponse.json(leaderboard);
}
