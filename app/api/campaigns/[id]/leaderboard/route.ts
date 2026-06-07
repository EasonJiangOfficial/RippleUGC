import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id: campaignId } = await params;

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true, userId: true },
  });

  if (!campaign || !campaign.brandId) {
    return NextResponse.json({ error: "Campaign not found or not a brand campaign" }, { status: 404 });
  }

  const isMember = await prisma.scheduledPost.findFirst({
    where: { campaignId, userId: userId! },
    select: { id: true },
  });

  const isOwner = campaign.userId === userId!;
  const isBrand = campaign.brandId === userId!;

  if (!isMember && !isOwner && !isBrand) {
    return NextResponse.json({ error: "Not a member of this campaign" }, { status: 403 });
  }

  const posts = await prisma.scheduledPost.findMany({
    where: {
      campaignId,
      status: "PUBLISHED",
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
