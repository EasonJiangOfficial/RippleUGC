/**
 * GET /api/campaigns/[id]/videos/[videoId]/view-history
 *
 * Views-over-time series for a single posted video (brand surface) — the
 * data source for the views-over-time line chart on the video-detail page
 * (app/campaigns/[id]/videos/[videoId]/page.tsx).
 *
 * Auth: byte-identical resolution + ownership/impersonation scope to the
 * sibling GET /api/campaigns/[id]/videos/[videoId] (this campaign must
 * belong to the acting user; under "View as", the campaign's owning org
 * must equal the bound scopeOrgId) — reused rather than reimplemented so
 * this route can never drift from that route's access boundary.
 *
 * One series per underlying PlatformPost (a unified/matched video can have
 * one member per platform, each synced independently, so their snapshot
 * timestamps are NOT aligned — the client charts them as independent series
 * sharing a numeric time axis, not a merged per-date row).
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string; videoId: string }> };

export interface ViewHistoryPoint {
  capturedAt: string;
  views: number;
  likes: number | null;
  comments: number | null;
}

export interface ViewHistorySeries {
  id: string;
  platform: string;
  username: string;
  points: ViewHistoryPoint[];
}

export interface ViewHistoryResponse {
  series: ViewHistorySeries[];
}

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id: campaignId, videoId } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
    select: {
      id: true,
      brandId: true,
      userId: true,
      masterCampaignId: true,
      connectedAccounts: { select: { id: true } },
    },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const accountIds = campaign.connectedAccounts.map((a) => a.id);

  // Resolve videoId → the list of underlying PlatformPost rows, scoped to
  // this campaign's accounts (mirrors the sibling detail route exactly).
  const unified = await prisma.unifiedVideo.findFirst({
    where: {
      id: videoId,
      userId: userId!,
      links: {
        some: { platformPost: { connectedAccountId: { in: accountIds } } },
      },
    },
    select: {
      links: {
        select: {
          platformPost: {
            select: {
              id: true,
              platform: true,
              connectedAccountId: true,
              connectedAccount: { select: { username: true } },
            },
          },
        },
      },
    },
  });

  let posts: { id: string; platform: string; username: string }[];

  if (unified) {
    posts = unified.links
      .filter((l) => accountIds.includes(l.platformPost.connectedAccountId))
      .map((l) => ({
        id: l.platformPost.id,
        platform: l.platformPost.platform,
        username: l.platformPost.connectedAccount.username,
      }));
  } else {
    const standalone = await prisma.platformPost.findFirst({
      where: { id: videoId, connectedAccountId: { in: accountIds } },
      select: {
        id: true,
        platform: true,
        connectedAccount: { select: { username: true } },
      },
    });
    if (!standalone) {
      // Not a UnifiedVideo or PlatformPost this campaign can see — matches
      // the sibling route's PublicCreatorVideo (inspiration) fallback,
      // which has no view-history table (out of v1 scope): treat as empty
      // rather than 404, so the UI's empty state renders instead of erroring.
      return NextResponse.json({ series: [] } satisfies ViewHistoryResponse);
    }
    posts = [
      {
        id: standalone.id,
        platform: standalone.platform,
        username: standalone.connectedAccount.username,
      },
    ];
  }

  if (posts.length === 0) {
    return NextResponse.json({ series: [] } satisfies ViewHistoryResponse);
  }

  const snapshots = await prisma.postViewSnapshot.findMany({
    where: { platformPostId: { in: posts.map((p) => p.id) } },
    orderBy: { capturedAt: "asc" },
    select: { platformPostId: true, views: true, likes: true, comments: true, capturedAt: true },
  });

  const pointsByPost = new Map<string, ViewHistoryPoint[]>();
  for (const s of snapshots) {
    const list = pointsByPost.get(s.platformPostId) ?? [];
    list.push({
      capturedAt: s.capturedAt.toISOString(),
      views: s.views,
      likes: s.likes,
      comments: s.comments,
    });
    pointsByPost.set(s.platformPostId, list);
  }

  const series: ViewHistorySeries[] = posts.map((p) => ({
    id: p.id,
    platform: p.platform,
    username: p.username,
    points: pointsByPost.get(p.id) ?? [],
  }));

  return NextResponse.json({ series } satisfies ViewHistoryResponse);
}
