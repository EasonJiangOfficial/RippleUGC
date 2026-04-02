/**
 * GET /api/unified-videos/[id] — single unified video detail
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const uv = await prisma.unifiedVideo.findUnique({
    where: { id },
    include: {
      links: {
        include: {
          platformPost: {
            include: {
              connectedAccount: {
                select: { username: true, platform: true, campaignId: true },
              },
            },
          },
        },
      },
    },
  });

  if (!uv || uv.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const posts = uv.links.map((link) => ({
    linkId: link.id,
    platformPostId: link.platformPost.id,
    platform: link.platformPost.platform,
    username: link.platformPost.connectedAccount.username,
    campaignId: link.platformPost.connectedAccount.campaignId,
    caption: link.platformPost.caption,
    mediaUrl: link.platformPost.mediaUrl,
    mediaType: link.platformPost.mediaType,
    viewCount: link.platformPost.viewCount,
    likeCount: link.platformPost.likeCount,
    commentCount: link.platformPost.commentCount,
    postedAt: link.platformPost.postedAt,
    manualOverride: link.manualOverride,
  }));

  return NextResponse.json({
    id: uv.id,
    label: uv.label,
    videoId: uv.videoId,
    createdAt: uv.createdAt,
    platformPosts: posts,
    aggregated: {
      totalViews: posts.reduce((sum, p) => sum + p.viewCount, 0),
      totalLikes: posts.reduce((sum, p) => sum + p.likeCount, 0),
      totalComments: posts.reduce((sum, p) => sum + p.commentCount, 0),
      platformCount: new Set(posts.map((p) => p.platform)).size,
      postCount: posts.length,
    },
  });
}
