/**
 * PATCH /api/brand/posts/[id]/unmatch — brand unmatches / re-matches a video
 *
 * A cross-platform matcher links the same video's IG / TikTok / YouTube posts
 * under one UnifiedVideo so the group pays ONCE. When the matcher grouped two
 * DIFFERENT videos by mistake, the brand can split one post out so it pays on
 * its own. Re-match links a standalone post back into another post's group.
 *
 * Body (zod), discriminated on `action`:
 *   { action: "unmatch" }
 *       → remove THIS post from its UnifiedVideo group. Writes MatchExclusion
 *         rows (per the post owner) so the auto-matcher won't silently re-link,
 *         and dissolves the group if ≤1 links remain. Mirrors
 *         DELETE /api/unified-videos/[id]/link/[linkId].
 *
 *   { action: "rematch", targetPostId: string }
 *       → link THIS (currently standalone) post into the same UnifiedVideo as
 *         targetPostId, creating the group if the target is also standalone.
 *         Both posts must be on the same campaign, on different platforms, and
 *         belong to a creator in THIS brand's program. Clears any prior
 *         MatchExclusion between the pair (a deliberate match supersedes it).
 *
 * The next pay-cycle calc reflects the change; closed cycles aren't eagerly
 * recomputed.
 *
 * Auth: requireBrandSession + guardBrandPost (no IDOR).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { guardBrandPost } from "../../_guard";

/** Thrown inside the rematch transaction to surface a 409. */
class ConflictError extends Error {}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("unmatch") }),
  z.object({
    action: z.literal("rematch"),
    targetPostId: z.string().min(1),
  }),
]);

type Params = { params: Promise<{ id: string }> };

/** Sort a pair of post ids into the canonical (A,B) order used everywhere. */
function pair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: postId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().formErrors.join(", ") || "Invalid input" },
      { status: 400 },
    );
  }

  const guard = await guardBrandPost(brandId!, postId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // ── UNMATCH ────────────────────────────────────────────────────────────────
  if (parsed.data.action === "unmatch") {
    if (!guard.unifiedVideoId) {
      // Already standalone — nothing to do, idempotent success.
      return NextResponse.json({ success: true, groupRemoved: false });
    }

    const ownerId = guard.creatorId;
    const otherPostIds = guard.groupPostIds.filter((id) => id !== postId);

    const groupRemoved = await prisma.$transaction(async (tx) => {
      // Remove this post's link. Tolerate a concurrent removal (P2025).
      try {
        await tx.unifiedVideoLink.delete({
          where: { platformPostId: postId },
        });
      } catch (err) {
        if (
          !(
            err &&
            typeof err === "object" &&
            "code" in err &&
            (err as { code?: string }).code === "P2025"
          )
        ) {
          throw err;
        }
      }

      // Stop the auto-matcher from re-linking this pair. Per the post OWNER.
      for (const otherId of otherPostIds) {
        const [a, b] = pair(postId, otherId);
        await tx.matchExclusion.upsert({
          where: {
            userId_platformPostIdA_platformPostIdB: {
              userId: ownerId,
              platformPostIdA: a,
              platformPostIdB: b,
            },
          },
          create: { userId: ownerId, platformPostIdA: a, platformPostIdB: b },
          update: {},
        });
      }

      // Dissolve the group if it dropped to ≤1 members (a match needs ≥2).
      const remaining = await tx.unifiedVideoLink.count({
        where: { unifiedVideoId: guard.unifiedVideoId! },
      });
      if (remaining <= 1) {
        await tx.unifiedVideo.deleteMany({
          where: { id: guard.unifiedVideoId! },
        });
        return true;
      }
      return false;
    });

    return NextResponse.json({ success: true, groupRemoved });
  }

  // ── REMATCH ──────────────────────────────────────────────────────────────
  // This post must currently be standalone.
  if (guard.unifiedVideoId) {
    return NextResponse.json(
      { error: "Post is already matched — unmatch it first" },
      { status: 409 },
    );
  }

  const { targetPostId } = parsed.data;
  if (targetPostId === postId) {
    return NextResponse.json(
      { error: "Cannot match a post to itself" },
      { status: 400 },
    );
  }

  // The target must also be a brand-owned post (no IDOR on the target).
  const targetGuard = await guardBrandPost(brandId!, targetPostId);
  if (!targetGuard.ok) {
    return NextResponse.json(
      { error: "Target post not found" },
      { status: targetGuard.status },
    );
  }

  // Same creator + same campaign (a UnifiedVideo only ever holds one
  // campaign's posts — finances resolves the whole group's rate from one).
  const [src, tgt] = await Promise.all([
    prisma.platformPost.findUnique({
      where: { id: postId },
      select: {
        platform: true,
        connectedAccount: { select: { userId: true, campaignId: true } },
      },
    }),
    prisma.platformPost.findUnique({
      where: { id: targetPostId },
      select: {
        platform: true,
        connectedAccount: { select: { userId: true, campaignId: true } },
      },
    }),
  ]);

  if (!src || !tgt) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  if (src.connectedAccount.userId !== tgt.connectedAccount.userId) {
    return NextResponse.json(
      { error: "Posts belong to different creators" },
      { status: 400 },
    );
  }
  if (
    src.connectedAccount.campaignId === null ||
    src.connectedAccount.campaignId !== tgt.connectedAccount.campaignId
  ) {
    return NextResponse.json(
      { error: "Posts must be on the same campaign" },
      { status: 400 },
    );
  }
  if (src.platform === tgt.platform) {
    return NextResponse.json(
      { error: "Posts must be on different platforms" },
      { status: 400 },
    );
  }

  const ownerId = src.connectedAccount.userId;
  const [a, b] = pair(postId, targetPostId);

  const result = await prisma.$transaction(async (tx) => {
    // Re-read the source link state inside the tx — a concurrent match may
    // have claimed it between the guard read and here.
    const srcLink = await tx.unifiedVideoLink.findUnique({
      where: { platformPostId: postId },
      select: { id: true },
    });
    if (srcLink) {
      throw new ConflictError("Post is already matched");
    }

    // A deliberate re-match supersedes any earlier unmatch exclusion.
    await tx.matchExclusion.deleteMany({
      where: { userId: ownerId, platformPostIdA: a, platformPostIdB: b },
    });

    const targetLink = await tx.unifiedVideoLink.findUnique({
      where: { platformPostId: targetPostId },
      select: { unifiedVideoId: true },
    });

    if (targetLink) {
      // Target already in a group — join it.
      await tx.unifiedVideoLink.create({
        data: {
          unifiedVideoId: targetLink.unifiedVideoId,
          platformPostId: postId,
          manualOverride: true,
        },
      });
      return { unifiedVideoId: targetLink.unifiedVideoId };
    }

    // Neither is grouped — create a fresh UnifiedVideo holding both.
    const uv = await tx.unifiedVideo.create({
      data: {
        userId: ownerId,
        links: {
          create: [
            { platformPostId: targetPostId, manualOverride: true },
            { platformPostId: postId, manualOverride: true },
          ],
        },
      },
      select: { id: true },
    });
    return { unifiedVideoId: uv.id };
  }).catch((err) => {
    if (err instanceof ConflictError) return { conflict: true as const };
    // P2002 = a concurrent match claimed one of the posts (unique
    // platformPostId). Surface as a 409, not a 500.
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: string }).code === "P2002"
    ) {
      return { conflict: true as const };
    }
    throw err;
  });

  if ("conflict" in result) {
    return NextResponse.json(
      { error: "One of the posts is already matched" },
      { status: 409 },
    );
  }

  return NextResponse.json({
    success: true,
    unifiedVideoId: result.unifiedVideoId,
  });
}
