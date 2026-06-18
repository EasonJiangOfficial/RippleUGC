/**
 * GET /api/brand/creators
 * Lists all creators who are members of the brand's UGC program, with
 * aggregated per-creator stats (views, videos, earnings, platforms).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";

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
  /** Public marketplace profile link, or null when the creator isn't listed. */
  publicProfileUrl: string | null;
}

export async function GET(_req: NextRequest) {
  // READ: any team member (owner OR manager) of the brand may list the
  // roster. Every query scopes on the resolved brandId — NOT the caller's
  // userId (a team member's own id matches zero memberships/payments).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // Load memberships with creator basic info
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId },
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
  const [connectedAccounts, viewStats, viewAggs, paidAggs] =
    await Promise.all([
      prisma.connectedAccount.findMany({
        where: {
          userId: { in: creatorIds },
          campaign: { brandId },
          disconnectedAt: null,
        },
        select: { userId: true, platform: true, username: true },
      }),
      // Per-creator views/videos from PlatformPost (the real metrics store),
      // across each member's connected accounts — replaces the old
      // scheduledPost.targets.viewCount sum, which read the empty/vestigial
      // PostTarget.viewCount and always produced 0.
      aggregateMemberViewStats(creatorIds, undefined, brandId),
      prisma.postTarget.groupBy({
        by: ["connectedAccountId"],
        _sum: { viewCount: true },
        where: {
          scheduledPost: {
            campaign: { brandId },
            status: "PUBLISHED",
            userId: { in: creatorIds },
          },
        },
      }),
      prisma.payment.groupBy({
        by: ["creatorId"],
        _sum: { amount: true },
        where: {
          brandId,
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
  for (const [creatorId, s] of viewStats.byCreator) {
    videoStatsByCreator.set(creatorId, {
      videoCount: s.videosPosted,
      totalViews: s.totalViews,
    });
  }

  const paidByCreator = new Map<string, number>();
  for (const entry of paidAggs) {
    paidByCreator.set(entry.creatorId, toNum(entry._sum.amount));
  }

  const [resolvedImages, profileUrls] = await Promise.all([
    Promise.all(memberships.map((m) => resolveDisplayImage(m.creator.image))),
    getPublicProfileUrls(creatorIds),
  ]);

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
      publicProfileUrl: profileUrls.get(m.creatorId) ?? null,
    };
  });

  return NextResponse.json({ creators });
}
