/**
 * GET /api/posts/[id]/view-history
 *
 * Views-over-time series for a single post — the creator's own click-through
 * surface (app/posts/[id]/page.tsx). Mirrors the resolution + ownership
 * boundary of the sibling GET /api/posts/[id] (a Ripple-published
 * ScheduledPost, OR — for a discovered/synced post never published through
 * Ripple — a UnifiedVideo/standalone PlatformPost owned by this creator's
 * OWN connected accounts), reused here rather than reimplemented so this
 * route can never drift from that route's access boundary. A post this
 * creator does not own resolves nothing under any of these ownership-scoped
 * queries and 404s (never reveals whether a foreign id exists).
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { scopeControlledCampaignIds } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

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

type ResolvedPost = { id: string; platform: string; username: string };

async function buildResponse(posts: ResolvedPost[]) {
  if (posts.length === 0) {
    return NextResponse.json({ series: [] } satisfies ViewHistoryResponse);
  }

  const snapshots = await prisma.postViewSnapshot.findMany({
    where: { platformPostId: { in: posts.map((p) => p.id) } },
    orderBy: { capturedAt: "asc" },
    select: {
      platformPostId: true,
      views: true,
      likes: true,
      comments: true,
      capturedAt: true,
    },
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

const notFound = () =>
  NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  // 1) A Ripple-published ScheduledPost owned by this creator.
  const scheduledPost = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: {
      campaign: { select: { id: true } },
      targets: {
        select: { connectedAccountId: true, platformPostId: true },
      },
    },
  });

  if (scheduledPost) {
    if (impersonating) {
      if (
        !scheduledPost.campaign ||
        !(
          await scopeControlledCampaignIds(scopeOrgId!, [scheduledPost.campaign.id])
        ).has(scheduledPost.campaign.id)
      ) {
        return notFound();
      }
    }

    const targetKeys = scheduledPost.targets
      .filter((t): t is typeof t & { platformPostId: string } => !!t.platformPostId)
      .map((t) => ({
        connectedAccountId: t.connectedAccountId,
        platformPostId: t.platformPostId,
      }));

    const platformPosts =
      targetKeys.length > 0
        ? await prisma.platformPost.findMany({
            where: {
              OR: targetKeys.map((k) => ({
                connectedAccountId: k.connectedAccountId,
                platformPostId: k.platformPostId,
              })),
            },
            select: {
              id: true,
              platform: true,
              connectedAccount: { select: { username: true } },
            },
          })
        : [];

    return buildResponse(
      platformPosts.map((pp) => ({
        id: pp.id,
        platform: pp.platform,
        username: pp.connectedAccount.username,
      })),
    );
  }

  // 2) Not a ScheduledPost — try as a UnifiedVideo owned by this creator.
  const unified = await prisma.unifiedVideo.findFirst({
    where: { id, userId: userId! },
    select: {
      links: {
        select: {
          platformPost: {
            select: {
              id: true,
              platform: true,
              connectedAccount: {
                select: { username: true, campaign: { select: { id: true } } },
              },
            },
          },
        },
      },
    },
  });

  if (unified && unified.links.length > 0) {
    if (impersonating) {
      const campaignIds = unified.links.map(
        (l) => l.platformPost.connectedAccount.campaign?.id ?? null,
      );
      if (campaignIds.some((cid) => cid === null)) return notFound();
      const allowed = await scopeControlledCampaignIds(
        scopeOrgId!,
        campaignIds as string[],
      );
      if (!(campaignIds as string[]).every((cid) => allowed.has(cid))) {
        return notFound();
      }
    }
    return buildResponse(
      unified.links.map((l) => ({
        id: l.platformPost.id,
        platform: l.platformPost.platform,
        username: l.platformPost.connectedAccount.username,
      })),
    );
  }

  // 3) Not a UnifiedVideo either — try as a standalone PlatformPost owned by
  // this creator's OWN connected account.
  const platformPost = await prisma.platformPost.findFirst({
    where: { id, connectedAccount: { userId: userId! } },
    select: {
      id: true,
      platform: true,
      connectedAccount: {
        select: { username: true, campaign: { select: { id: true } } },
      },
    },
  });

  if (platformPost) {
    const campaign = platformPost.connectedAccount.campaign;
    if (
      impersonating &&
      (!campaign ||
        !(await scopeControlledCampaignIds(scopeOrgId!, [campaign.id])).has(
          campaign.id,
        ))
    ) {
      return notFound();
    }
    return buildResponse([
      {
        id: platformPost.id,
        platform: platformPost.platform,
        username: platformPost.connectedAccount.username,
      },
    ]);
  }

  return notFound();
}
