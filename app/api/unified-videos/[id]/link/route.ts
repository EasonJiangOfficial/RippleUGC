/**
 * POST /api/unified-videos/[id]/link — manually link a PlatformPost to a group
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  platformPostId: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Parse + validate the body — bad input → 400, never an uncaught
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

  // Verify the unified video belongs to the user and load its current
  // links (we need their platforms to enforce the one-per-platform cap).
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id },
    include: {
      links: {
        include: {
          platformPost: { select: { platform: true } },
        },
      },
    },
  });
  if (!uv || uv.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Verify the PlatformPost belongs to the user
  const platformPost = await prisma.platformPost.findUnique({
    where: { id: body.platformPostId },
    include: { connectedAccount: { select: { userId: true } } },
  });
  if (!platformPost || platformPost.connectedAccount.userId !== userId) {
    return NextResponse.json(
      { error: "Platform post not found" },
      { status: 404 }
    );
  }

  // Check if already linked somewhere
  const existingLink = await prisma.unifiedVideoLink.findUnique({
    where: { platformPostId: body.platformPostId },
  });
  if (existingLink) {
    return NextResponse.json(
      { error: "This post is already linked to a group" },
      { status: 409 }
    );
  }

  // A unified group holds at most one post per platform — reject a post
  // whose platform is already represented in the group, and reject a 4th
  // post (only IG + TikTok + YouTube can ever co-exist).
  const existingPlatforms = new Set(
    uv.links.map((l) => l.platformPost.platform)
  );
  if (existingPlatforms.has(platformPost.platform)) {
    return NextResponse.json(
      {
        error:
          "This group already has a post from that platform — one post per platform",
      },
      { status: 409 }
    );
  }
  if (uv.links.length >= 3) {
    return NextResponse.json(
      { error: "A unified video can hold at most 3 posts" },
      { status: 409 }
    );
  }

  const link = await prisma.unifiedVideoLink.create({
    data: {
      unifiedVideoId: id,
      platformPostId: body.platformPostId,
      manualOverride: true,
    },
  });

  return NextResponse.json(link, { status: 201 });
}
