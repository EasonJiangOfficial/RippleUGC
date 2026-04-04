/**
 * POST /api/finances/exclude
 * Toggle excludeFromEarnings on a PlatformPost (or all posts in a UnifiedVideo).
 * Body: { id: string, exclude: boolean }
 * The id can be a PlatformPost ID or a UnifiedVideo ID.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  id: z.string().min(1),
  exclude: z.boolean(),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { id, exclude } = parsed.data;

  // Try as a UnifiedVideo first (updates all linked PlatformPosts)
  const unified = await prisma.unifiedVideo.findUnique({
    where: { id },
    include: { links: { select: { platformPostId: true } } },
  });

  if (unified) {
    // Verify ownership
    if (unified.userId !== userId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const postIds = unified.links.map((l) => l.platformPostId);
    await prisma.platformPost.updateMany({
      where: { id: { in: postIds } },
      data: { excludeFromEarnings: exclude },
    });
    return NextResponse.json({ success: true, updated: postIds.length });
  }

  // Try as a standalone PlatformPost
  const post = await prisma.platformPost.findUnique({
    where: { id },
    include: { connectedAccount: { select: { userId: true } } },
  });

  if (!post || post.connectedAccount.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.platformPost.update({
    where: { id },
    data: { excludeFromEarnings: exclude },
  });

  return NextResponse.json({ success: true, updated: 1 });
}
