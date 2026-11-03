/**
 * GET /api/campaigns/[id]/videos/[videoId]
 *
 * Returns detail for a single posted video (either a UnifiedVideo group or
 * a standalone PlatformPost). Includes per-platform metrics breakdown.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string; videoId: string }> };

function buildPostDetail(p: {
  id: string;
  platform: string;
  platformPostId: string;
  caption: string | null;
  mediaUrl: string | null;
  permalinkUrl: string | null;
  mediaType: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  connectedAccountId: string;
  connectedAccount: { username: string; platform: string };
}) {
  return {
    id: p.id,
    platform: p.platform,
    platformPostId: p.platformPostId,
    caption: p.caption,
    mediaUrl: p.mediaUrl,
    // Canonical post URL captured at sync time — the client's click-through
    // PREFERS it over constructing (B3).
    permalinkUrl: p.permalinkUrl,
    mediaType: p.mediaType,
    viewCount: p.viewCount,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    postedAt: p.postedAt,
    username: p.connectedAccount.username,
  };
}

const postSelect = {
  id: true,
  platform: true,
  platformPostId: true,
  caption: true,
  mediaUrl: true,
  permalinkUrl: true,
  mediaType: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  postedAt: true,
  // connectedAccountId is used to scope unified-video members to the
  // requesting campaign; buildPostDetail ignores it.
  connectedAccountId: true,
  connectedAccount: { select: { username: true, platform: true } },
} as const;

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id: campaignId, videoId } = await params;

  // Verify campaign ownership
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
    // brandId/userId/masterCampaignId feed the impersonation tenant guard below.
    select: {
      id: true,
      name: true,
      color: true,
      brandId: true,
      userId: true,
      masterCampaignId: true,
      connectedAccounts: { select: { id: true } },
    },
  });

  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read a single-video detail of a campaign owned by ANOTHER brand M belongs to.
  // Admit iff the campaign's owning org === the bound org (`scopeOrgId`). 404
  // (this route's not-owned style). No-op off-impersonation → byte-identical self.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const accountIds = campaign.connectedAccounts.map((a) => a.id);

  // Try as UnifiedVideo first (grouped match). Scope to this campaign — the
  // match must have at least one member posted from one of the campaign's
  // connected accounts, otherwise a user could open a unified video from
  // campaign B under campaign A's URL.
  const unified = await prisma.unifiedVideo.findFirst({
    where: {
      id: videoId,
      userId: userId!,
      links: {
        some: {
          platformPost: { connectedAccountId: { in: accountIds } },
        },
      },
    },
    select: {
      id: true,
      label: true,
      links: {
        select: {
          id: true,
          platformPost: { select: postSelect },
        },
      },
    },
  });

  if (unified) {
    // Only surface members posted from this campaign's accounts — a unified
    // video can in principle span accounts that belong to different
    // campaigns, and the detail view must stay scoped like the list route.
    const posts = unified.links
      .filter((l) => accountIds.includes(l.platformPost.connectedAccountId))
      .map((l) => ({
        ...buildPostDetail(l.platformPost),
        linkId: l.id,
        unifiedVideoId: unified.id,
      }));

    return NextResponse.json({
      id: unified.id,
      type: "unified",
      label: unified.label,
      posts,
      // A cross-posted video's figures are its BEST platform copy's, never the sum
      // (owner 2026-11-03; lib/org/video-group.ts). Field names kept for clients.
      totalViews: Math.max(0, ...posts.map((p) => p.viewCount)),
      totalLikes: Math.max(0, ...posts.map((p) => p.likeCount)),
      totalComments: Math.max(0, ...posts.map((p) => p.commentCount)),
      caption: posts.find((p) => p.caption)?.caption ?? null,
      mediaUrl: posts.find((p) => p.mediaUrl)?.mediaUrl ?? null,
      postedAt: posts[0]?.postedAt ?? null,
      campaign: { id: campaign.id, name: campaign.name, color: campaign.color },
    });
  }

  // Try as standalone PlatformPost
  const post = await prisma.platformPost.findFirst({
    where: { id: videoId, connectedAccountId: { in: accountIds } },
    select: postSelect,
  });

  if (post) {
    const detail = buildPostDetail(post);

    return NextResponse.json({
      id: post.id,
      type: "standalone",
      label: null,
      posts: [detail],
      totalViews: detail.viewCount,
      totalLikes: detail.likeCount,
      totalComments: detail.commentCount,
      caption: detail.caption,
      mediaUrl: detail.mediaUrl,
      postedAt: detail.postedAt,
      campaign: { id: campaign.id, name: campaign.name, color: campaign.color },
    });
  }

  // Try as PublicCreatorVideo (inspiration video)
  const inspirationVideo = await prisma.publicCreatorVideo.findFirst({
    where: { id: videoId },
    include: { creator: true },
  });

  if (inspirationVideo) {
    const inspPost = {
      id: inspirationVideo.id,
      platform: inspirationVideo.creator.platform,
      platformPostId: inspirationVideo.platformVideoId,
      caption: inspirationVideo.caption,
      mediaUrl: inspirationVideo.thumbnailUrl,
      // Inspiration rows already store their canonical URL — surface it
      // under the same key the PlatformPost branches use (B3).
      permalinkUrl: inspirationVideo.postUrl,
      mediaType: "VIDEO",
      viewCount: inspirationVideo.viewCount,
      likeCount: inspirationVideo.likeCount,
      commentCount: inspirationVideo.commentCount,
      postedAt: inspirationVideo.postedAt,
      username: inspirationVideo.creator.username,
    };

    return NextResponse.json({
      id: inspirationVideo.id,
      type: "inspiration",
      label: null,
      posts: [inspPost],
      totalViews: inspPost.viewCount,
      totalLikes: inspPost.likeCount,
      totalComments: inspPost.commentCount,
      caption: inspPost.caption,
      mediaUrl: inspPost.mediaUrl,
      postedAt: inspPost.postedAt,
      postUrl: inspirationVideo.postUrl,
      campaign: { id: campaign.id, name: campaign.name, color: campaign.color },
    });
  }

  return NextResponse.json({ error: "Video not found" }, { status: 404 });
}
