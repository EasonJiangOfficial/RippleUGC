/**
 * GET /api/campaigns/[id]/stats — aggregate engagement metrics for a single campaign.
 *
 * Aggregates PlatformPost rows across all ConnectedAccounts assigned to the
 * campaign, excluding soft-disconnected accounts (mirrors the dashboard filter
 * so totals stay consistent post-disconnect). Connected accounts are returned
 * even when disconnected so the UI can render them as inactive.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface CampaignStatsResponse {
  postCount: number;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  connectedAccounts: Array<{
    id: string;
    platform: Platform;
    username: string;
    profilePictureUrl: string | null;
    followersCount: number | null;
    mediaCount: number | null;
  }>;
}

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const [aggregate, accounts] = await Promise.all([
    prisma.platformPost.aggregate({
      where: {
        connectedAccount: {
          campaignId: id,
          disconnectedAt: null,
        },
      },
      _sum: {
        viewCount: true,
        likeCount: true,
        commentCount: true,
        shareCount: true,
        savedCount: true,
      },
      _count: true,
    }),
    prisma.connectedAccount.findMany({
      where: { campaignId: id },
      select: {
        id: true,
        platform: true,
        username: true,
        profilePictureUrl: true,
        followersCount: true,
        mediaCount: true,
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const response: CampaignStatsResponse = {
    postCount: aggregate._count,
    viewCount: aggregate._sum.viewCount ?? 0,
    likeCount: aggregate._sum.likeCount ?? 0,
    commentCount: aggregate._sum.commentCount ?? 0,
    shareCount: aggregate._sum.shareCount ?? 0,
    savedCount: aggregate._sum.savedCount ?? 0,
    connectedAccounts: accounts.map((a) => ({
      id: a.id,
      platform: a.platform as Platform,
      username: a.username,
      profilePictureUrl: a.profilePictureUrl,
      followersCount: a.followersCount,
      mediaCount: a.mediaCount,
    })),
  };

  return NextResponse.json(response);
}
