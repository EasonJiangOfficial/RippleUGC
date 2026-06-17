/**
 * GET /api/sapient/my-videos — the caller's recently-posted videos, for the
 * "pick one of your posts" input on the Video Feedback page. MAX/ADMIN-gated.
 *
 * NOTE: IG mediaUrls can be thumbnails / expire; the most reliable scan inputs
 * are Upload + a direct/Drive link. We surface posts as a convenience and let
 * a failed scan report back honestly.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSapientAccess } from "@/lib/sapient/access";

export async function GET() {
  const access = await requireSapientAccess();
  if (access.error) return access.error;

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: access.userId },
      mediaUrl: { not: null },
    },
    orderBy: { postedAt: "desc" },
    take: 60,
    select: {
      id: true,
      platform: true,
      caption: true,
      mediaUrl: true,
      permalinkUrl: true,
      viewCount: true,
      postedAt: true,
    },
  });

  return NextResponse.json({
    videos: posts.map((p) => ({
      id: p.id,
      platform: p.platform,
      caption: p.caption?.slice(0, 120) ?? null,
      thumbnailUrl: p.mediaUrl,
      // Prefer the canonical permalink; fall back to the media URL.
      videoUrl: p.permalinkUrl ?? p.mediaUrl,
      viewCount: p.viewCount,
      postedAt: p.postedAt,
    })),
  });
}
