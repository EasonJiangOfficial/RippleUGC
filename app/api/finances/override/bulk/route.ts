/**
 * POST /api/finances/override/bulk
 *
 * Set (or clear) a manual earnings override for many finances rows at once.
 * Each `earningId` may be either a UnifiedVideo id (cross-platform group) or
 * a single PlatformPost id (standalone).
 *
 * Body (zod-validated):
 *   { earningIds: string[] (max 200), amount: number | null }
 *
 *   - amount === null clears the override on every selected row.
 *   - For UnifiedVideo earnings, the override is propagated to ALL linked
 *     PlatformPosts.
 *   - Ownership for ALL ids is verified BEFORE any writes — atomic-or-nothing.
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
  earningIds: z.array(z.string().min(1)).min(1).max(200),
  amount: z.number().nullable(),
});

export async function POST(req: NextRequest) {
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

  const { earningIds, amount } = parsed.data;

  if (amount !== null && (Number.isNaN(amount) || !Number.isFinite(amount) || amount < 0)) {
    return NextResponse.json(
      { error: "amount must be a non-negative finite number or null" },
      { status: 400 }
    );
  }

  // De-dupe so that an id supplied as both unified + standalone (shouldn't
  // happen, but defensive) is not processed twice.
  const uniqueIds = Array.from(new Set(earningIds));

  // 1. Resolve each earningId — fan out to PlatformPost ids for unified groups.
  //    Verify ownership across the board before writing anything.
  const unifieds = await prisma.unifiedVideo.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      userId: true,
      links: { select: { platformPostId: true } },
    },
  });
  const unifiedMap = new Map(unifieds.map((u) => [u.id, u]));

  // The remaining ids that aren't unified videos — treat as PlatformPost ids.
  const platformPostCandidateIds = uniqueIds.filter(
    (id) => !unifiedMap.has(id)
  );

  const standalonePosts = platformPostCandidateIds.length === 0
    ? []
    : await prisma.platformPost.findMany({
        where: { id: { in: platformPostCandidateIds } },
        select: {
          id: true,
          connectedAccount: { select: { userId: true } },
        },
      });
  const standaloneMap = new Map(standalonePosts.map((p) => [p.id, p]));

  // Verify every supplied id resolved AND is owned by the caller.
  const platformPostIdsToUpdate = new Set<string>();

  for (const id of uniqueIds) {
    const unified = unifiedMap.get(id);
    if (unified) {
      if (unified.userId !== userId) {
        return NextResponse.json(
          { error: "One or more earnings not found" },
          { status: 404 }
        );
      }
      for (const link of unified.links) {
        platformPostIdsToUpdate.add(link.platformPostId);
      }
      continue;
    }

    const post = standaloneMap.get(id);
    if (!post || post.connectedAccount.userId !== userId) {
      return NextResponse.json(
        { error: "One or more earnings not found" },
        { status: 404 }
      );
    }
    platformPostIdsToUpdate.add(post.id);
  }

  if (platformPostIdsToUpdate.size === 0) {
    return NextResponse.json({ success: true, updatedRows: 0 });
  }

  // 2. Atomic write — all-or-nothing.
  const result = await prisma.platformPost.updateMany({
    where: { id: { in: Array.from(platformPostIdsToUpdate) } },
    data: { manualEarningsOverride: amount },
  });

  return NextResponse.json({ success: true, updatedRows: result.count });
}
