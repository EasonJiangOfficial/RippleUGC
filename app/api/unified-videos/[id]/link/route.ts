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
  const body = schema.parse(await req.json());

  // Verify the unified video belongs to the user
  const uv = await prisma.unifiedVideo.findUnique({ where: { id } });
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

  const link = await prisma.unifiedVideoLink.create({
    data: {
      unifiedVideoId: id,
      platformPostId: body.platformPostId,
      manualOverride: true,
    },
  });

  return NextResponse.json(link, { status: 201 });
}
