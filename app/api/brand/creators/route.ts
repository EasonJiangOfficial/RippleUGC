/**
 * GET /api/brand/creators
 * Lists all creators who are members of the brand's UGC program, with
 * aggregated per-creator stats (views, videos, earnings, platforms).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { resolveDisplayImage } from "@/lib/resolve-image";

interface CreatorSummary {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  username: string | null;
  totalViews: number;
  videoCount: number;
  connectedAccountCount: number;
  platforms: string[];
  totalPaid: number;
  joinedAt: string;
}

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }

  const campaign = await getOrCreateBrandCampaign(userId!);

  // Load memberships with creator basic info
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: userId! },
    orderBy: { joinedAt: "desc" },
    include: {
      creator: {
        select: { id: true, name: true, email: true, image: true },
      },
    },
  });

  if (memberships.length === 0) {
    return NextResponse.json({ creators: [] });
  }

  const creatorIds = memberships.map((m) => m.creatorId);

  // Fetch per-creator aggregates in parallel
  const [connectedAccounts, publishedPosts, viewAggs, paidAggs] =
    await Promise.all([
      prisma.connectedAccount.findMany({
        where: {
          userId: { in: creatorIds },
          disconnectedAt: null,
        },
        select: { userId: true, platform: true, username: true },
      }),
      prisma.scheduledPost.findMany({
        where: {
          campaignId: campaign.id,
          status: "PUBLISHED",
          userId: { in: creatorIds },
        },
        select: {
          userId: true,
          targets: { select: { viewCount: true } },
        },
      }),
      prisma.postTarget.groupBy({
        by: ["connectedAccountId"],
        _sum: { viewCount: true },
        where: {
          scheduledPost: {
            campaignId: campaign.id,
            status: "PUBLISHED",
            userId: { in: creatorIds },
          },
        },
      }),
      prisma.payment.groupBy({
        by: ["creatorId"],
        _sum: { amount: true },
        where: {
          brandId: userId!,
          campaignId: campaign.id,
          creatorId: { in: creatorIds },
          status: { in: ["SENT", "CONFIRMED"] },
        },
      }),
    ]);

  // viewAggs currently unused at creator-level (we sum from publishedPosts.targets) — keep to avoid duplicate scans if we need later
  void viewAggs;

  // Build lookup maps
  const accountsByCreator = new Map<
    string,
    { platforms: Set<string>; count: number; firstUsername: string | null }
  >();
  for (const acc of connectedAccounts) {
    const existing = accountsByCreator.get(acc.userId) ?? {
      platforms: new Set<string>(),
      count: 0,
      firstUsername: null,
    };
    existing.platforms.add(acc.platform);
    existing.count += 1;
    if (!existing.firstUsername) existing.firstUsername = acc.username;
    accountsByCreator.set(acc.userId, existing);
  }

  const videoStatsByCreator = new Map<
    string,
    { videoCount: number; totalViews: number }
  >();
  for (const post of publishedPosts) {
    const stats = videoStatsByCreator.get(post.userId) ?? {
      videoCount: 0,
      totalViews: 0,
    };
    const postViews = post.targets.reduce(
      (sum, t) => sum + (t.viewCount ?? 0),
      0,
    );
    videoStatsByCreator.set(post.userId, {
      videoCount: stats.videoCount + 1,
      totalViews: stats.totalViews + postViews,
    });
  }

  const paidByCreator = new Map<string, number>();
  for (const entry of paidAggs) {
    paidByCreator.set(entry.creatorId, toNum(entry._sum.amount));
  }

  const resolvedImages = await Promise.all(
    memberships.map((m) => resolveDisplayImage(m.creator.image)),
  );

  const creators: CreatorSummary[] = memberships.map((m, i) => {
    const acc = accountsByCreator.get(m.creatorId);
    const stats = videoStatsByCreator.get(m.creatorId);
    return {
      id: m.creator.id,
      name: m.creator.name,
      email: m.creator.email,
      image: resolvedImages[i],
      username: acc?.firstUsername ?? null,
      totalViews: stats?.totalViews ?? 0,
      videoCount: stats?.videoCount ?? 0,
      connectedAccountCount: acc?.count ?? 0,
      platforms: acc ? Array.from(acc.platforms).sort() : [],
      totalPaid: paidByCreator.get(m.creatorId) ?? 0,
      joinedAt: m.joinedAt.toISOString(),
    };
  });

  return NextResponse.json({ creators });
}
