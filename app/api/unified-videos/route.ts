/**
 * GET  /api/unified-videos       — list unified videos with aggregated stats
 * POST /api/unified-videos/match — enqueue a match job for the current user
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { matchQueue } from "@/lib/queue";
import { markedIrrelevantActor } from "@/lib/marked-irrelevant";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = req.nextUrl;
  const page = Math.max(1, Number(searchParams.get("page") ?? "1"));
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit") ?? "20")));
  const campaignId = searchParams.get("campaignId") ?? undefined;

  const where = {
    userId: userId!,
    ...(campaignId
      ? {
          links: {
            some: {
              platformPost: {
                connectedAccount: { campaignId },
              },
            },
          },
        }
      : {}),
  };

  const [total, unifiedVideos] = await Promise.all([
    prisma.unifiedVideo.count({ where }),
    prisma.unifiedVideo.findMany({
      where,
      include: {
        links: {
          include: {
            platformPost: {
              include: {
                connectedAccount: {
                  select: { username: true, platform: true },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const items = unifiedVideos.map((uv) => {
    const posts = uv.links.map((link) => ({
      linkId: link.id,
      platformPostId: link.platformPost.id,
      platform: link.platformPost.platform,
      username: link.platformPost.connectedAccount.username,
      caption: link.platformPost.caption,
      mediaUrl: link.platformPost.mediaUrl,
      // Click-through to the live post: stored canonical URL (B3) plus the
      // platform-EXTERNAL post id for URL construction when no permalink is
      // stored (the serialized `platformPostId` above is the DB ROW id the
      // panel's heal/irrelevant endpoints key on — a long-standing misnomer).
      permalinkUrl: link.platformPost.permalinkUrl ?? null,
      externalPostId: link.platformPost.platformPostId,
      viewCount: link.platformPost.viewCount,
      likeCount: link.platformPost.likeCount,
      commentCount: link.platformPost.commentCount,
      postedAt: link.platformPost.postedAt,
      manualOverride: link.manualOverride,
      // "Mark Irrelevant" on the creator lens: the group keeps its links
      // (flag != unmatch) but the shared panel renders the flagged state.
      // The actor ("BRAND" | "CREATOR") drives the undo affordance — a
      // creator may only undo their OWN marks (money safety).
      markedIrrelevant: link.platformPost.markedIrrelevantAt != null,
      markedIrrelevantBy: markedIrrelevantActor(link.platformPost),
    }));

    return {
      id: uv.id,
      label: uv.label,
      videoId: uv.videoId,
      createdAt: uv.createdAt,
      platformPosts: posts,
      aggregated: {
        // A cross-posted video's figures are its BEST platform copy's, never the sum
        // (owner 2026-11-03; lib/org/video-group.ts). Field names kept for clients.
        totalViews: Math.max(0, ...posts.map((p) => p.viewCount)),
        totalLikes: Math.max(0, ...posts.map((p) => p.likeCount)),
        totalComments: Math.max(0, ...posts.map((p) => p.commentCount)),
        platformCount: new Set(posts.map((p) => p.platform)).size,
        postCount: posts.length,
      },
    };
  });

  return NextResponse.json({ items, total, page, limit });
}

// POST removed — auto-matching now only runs on first OAuth connect.
// Use POST /api/unified-videos/create for manual matching.
