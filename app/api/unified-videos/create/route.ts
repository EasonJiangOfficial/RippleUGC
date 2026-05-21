/**
 * POST /api/unified-videos/create — manually create a unified video group
 * from 2 or 3 platform posts, one per platform (Instagram / TikTok /
 * YouTube). A unified group holds at most one post per platform.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  // 2 or 3 posts — one per platform (IG / TikTok / YouTube). Duplicate
  // ids are rejected so a post can't be linked to itself.
  platformPostIds: z
    .array(z.string().min(1))
    .min(2)
    .max(3)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Duplicate platform post ids",
    }),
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

  // Parse + validate the body. Bad input → 400, never an uncaught
  // ZodError (which would surface as a 500 with a stack trace).
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }
  const body = parsed.data;

  // Fetch all requested platform posts with ownership info
  const posts = await prisma.platformPost.findMany({
    where: { id: { in: body.platformPostIds } },
    include: {
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { id: true } },
    },
  });

  // Verify every requested post exists
  if (posts.length !== body.platformPostIds.length) {
    return NextResponse.json(
      { error: "One or more platform posts not found" },
      { status: 404 }
    );
  }

  // Verify every post belongs to the user
  for (const post of posts) {
    if (post.connectedAccount.userId !== userId) {
      return NextResponse.json(
        { error: "Platform post not found" },
        { status: 404 }
      );
    }
  }

  // A unified group holds at most one post per platform — every post in
  // the request must be on a distinct platform (IG / TikTok / YouTube).
  const platforms = new Set(posts.map((p) => p.platform));
  if (platforms.size !== posts.length) {
    return NextResponse.json(
      { error: "Each post must be from a different platform" },
      { status: 400 }
    );
  }

  // Verify none is already linked to a unified group
  for (const post of posts) {
    if (post.unifiedVideoLink) {
      return NextResponse.json(
        { error: "One or more posts are already linked to a group" },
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
