/**
 * PATCH /api/finances/override
 *
 * Set (or clear) a manual earnings override for a finances row.
 * The `earningId` may be either a UnifiedVideo id (cross-platform group) or
 * a single PlatformPost id (standalone). Both are returned by /api/finances.
 *
 * Body (zod-validated):
 *   { earningId: string, amount: number | null }
 *
 *   - amount === null clears the override.
 *   - For a UnifiedVideo earning, the override is written to ALL linked
 *     PlatformPost rows so it applies regardless of which platform.
 *   - For a standalone PlatformPost, only that single row is updated.
 *
 * Auth: requireSession + ownership check via ConnectedAccount.userId.
 *
 * Response: { success: true, updatedRows: number }
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  earningId: z.string().min(1),
  amount: z.number().nullable(),
});

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { earningId, amount } = parsed.data;

  if (amount !== null && (Number.isNaN(amount) || !Number.isFinite(amount) || amount < 0)) {
    return NextResponse.json(
      { error: "amount must be a non-negative finite number or null" },
      { status: 400 }
    );
  }

  // Try as UnifiedVideo first (writes to all linked PlatformPosts)
  const unified = await prisma.unifiedVideo.findUnique({
    where: { id: earningId },
    select: {
      userId: true,
      links: { select: { platformPostId: true } },
    },
  });

  if (unified) {
    if (unified.userId !== userId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const postIds = unified.links.map((l) => l.platformPostId);
    if (postIds.length === 0) {
      return NextResponse.json({ success: true, updatedRows: 0 });
    }

    const result = await prisma.platformPost.updateMany({
      where: { id: { in: postIds } },
      data: { manualEarningsOverride: amount },
    });

    return NextResponse.json({ success: true, updatedRows: result.count });
  }

  // Otherwise treat as a standalone PlatformPost id
  const post = await prisma.platformPost.findUnique({
    where: { id: earningId },
    select: {
      id: true,
      connectedAccount: { select: { userId: true } },
    },
  });

  if (!post || post.connectedAccount.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.platformPost.update({
    where: { id: post.id },
    data: { manualEarningsOverride: amount },
  });

  return NextResponse.json({ success: true, updatedRows: 1 });
}
