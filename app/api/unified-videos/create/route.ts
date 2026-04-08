/**
 * POST /api/unified-videos/create — manually create a unified video group
 * from exactly 2 platform posts (1 Instagram + 1 TikTok).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  platformPostIds: z.array(z.string().min(1)).length(2),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { allowed } = await checkRateLimit(`create-match:${userId}`, {
    maxRequests: 10,
    windowSec: 60,
  });
  if (!allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429 }
    );
  }

  const body = schema.parse(await req.json());

  // Fetch both platform posts with ownership info
  const posts = await prisma.platformPost.findMany({
    where: { id: { in: body.platformPostIds } },
    include: {
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { id: true } },
    },
  });

  // Verify both exist
  if (posts.length !== 2) {
    return NextResponse.json(
      { error: "One or both platform posts not found" },
      { status: 404 }
    );
  }

  // Verify both belong to the user
  for (const post of posts) {
    if (post.connectedAccount.userId !== userId) {
      return NextResponse.json(
        { error: "Platform post not found" },
        { status: 404 }
      );
    }
  }

  // Verify one is INSTAGRAM and one is TIKTOK
  const platforms = new Set(posts.map((p) => p.platform));
  if (platforms.size !== 2) {
    return NextResponse.json(
      { error: "Posts must be from different platforms (1 Instagram + 1 TikTok)" },
      { status: 400 }
    );
  }

  // Verify neither is already linked to a unified group
  for (const post of posts) {
    if (post.unifiedVideoLink) {
      return NextResponse.json(
        { error: "One or both posts are already linked to a group" },
        { status: 409 }
      );
    }
  }

  // Create the unified video with both links in a transaction
  const group = await prisma.$transaction(async (tx) => {
    const unifiedVideo = await tx.unifiedVideo.create({
      data: {
        userId,
        links: {
          create: posts.map((post) => ({
            platformPostId: post.id,
            manualOverride: true,
          })),
        },
      },
      include: { links: true },
    });

    return unifiedVideo;
  });

  return NextResponse.json(group, { status: 201 });
}
