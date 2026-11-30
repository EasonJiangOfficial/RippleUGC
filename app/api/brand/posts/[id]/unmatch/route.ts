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
 *         Both posts must be on this brand's campaigns, on different platforms, and
 *         belong to a creator in THIS brand's program. When the target is
 *         already in a group, the WHOLE resulting group is validated: no member
 *         may share src's platform, the group stays ≤3 posts, and every member
 *         must be the same creator + brand as src. Clears any prior
 *         MatchExclusion between src and the target AND every existing group
 *         member (both directions) so a deliberate match isn't re-split.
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

/**
 * Thrown inside the rematch transaction when the target group fails a validity
 * gate (platform collision, group too large, cross-creator/campaign). Surfaces
 * as a 400 — the request is well-formed but the resulting group is invalid.
 */
class GroupValidationError extends Error {}

/** A UnifiedVideo group holds at most this many platform posts (IG+TikTok+YT+Facebook). */
const MAX_GROUP_SIZE = 4;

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
      { error: "Post is already matched. Unmatch it first" },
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

  // Same creator + same brand. Per-row fallback rates handle same-brand rows
  // whose accounts live on different creator-owned campaign copies.
  const [src, tgt] = await Promise.all([
    prisma.platformPost.findUnique({
      where: { id: postId },
      select: {
        platform: true,
        connectedAccount: {
          select: {
            userId: true,
            campaignId: true,
            campaign: { select: { brandId: true } },
          },
        },
      },
    }),
    prisma.platformPost.findUnique({
      where: { id: targetPostId },
      select: {
        platform: true,
        connectedAccount: {
          select: {
            userId: true,
            campaignId: true,
            campaign: { select: { brandId: true } },
          },
        },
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
    src.connectedAccount.campaign?.brandId !== brandId ||
    tgt.connectedAccount.campaign?.brandId !== brandId
  ) {
    return NextResponse.json(
      { error: "Posts must be on this brand's UGC deals" },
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

    const targetLink = await tx.unifiedVideoLink.findUnique({
      where: { platformPostId: targetPostId },
      select: { unifiedVideoId: true },
    });

    if (targetLink) {
      // Target is already in a group. Load EVERY current member of that group
      // (with platform + creator + brand) and validate the resulting group
      // before joining — the old code only compared src.platform vs the single
      // target, so it could (a) duplicate a platform already in the group,
      // (b) overflow past 3 members, or (c) splice a post into a group that
      // belongs to a different creator/campaign.
      const members = await tx.unifiedVideoLink.findMany({
        where: { unifiedVideoId: targetLink.unifiedVideoId },
        select: {
          platformPostId: true,
          platformPost: {
            select: {
              platform: true,
              connectedAccount: {
                select: {
                  userId: true,
                  campaignId: true,
                  campaign: { select: { brandId: true } },
                },
              },
            },
          },
        },
      });

      // (b) Adding src must not push the group past the platform ceiling.
      if (members.length + 1 > MAX_GROUP_SIZE) {
        throw new GroupValidationError(
          "Group already has the maximum number of platforms",
        );
      }

      for (const m of members) {
        // (a) No existing member may share src's platform — a unified video is
        // one post per platform.
        if (m.platformPost.platform === src.platform) {
          throw new GroupValidationError(
            "Group already has a post on this platform",
          );
        }
        // (c) No cross-creator / cross-brand groups.
        if (
          m.platformPost.connectedAccount.userId !== ownerId ||
          m.platformPost.connectedAccount.campaign?.brandId !== brandId
        ) {
          throw new GroupValidationError(
            "Group belongs to a different creator or brand",
          );
        }
      }

      // A deliberate re-match supersedes any earlier unmatch exclusion between
      // src and the target AS WELL AS every existing member of the group (both
      // directions). The old code cleared only the (src, target) pair, leaving
      // stale exclusions that would let the auto-matcher fight this manual join.
      const memberIds = members.map((m) => m.platformPostId);
      const exclusionPairs = [targetPostId, ...memberIds]
        .filter((id) => id !== postId)
        .map((id) => pair(postId, id));
      if (exclusionPairs.length > 0) {
        await tx.matchExclusion.deleteMany({
          where: {
            userId: ownerId,
            OR: exclusionPairs.map(([pa, pb]) => ({
              platformPostIdA: pa,
              platformPostIdB: pb,
            })),
          },
        });
      }

      // Join the existing group.
      await tx.unifiedVideoLink.create({
        data: {
          unifiedVideoId: targetLink.unifiedVideoId,
          platformPostId: postId,
          manualOverride: true,
        },
      });
      return { unifiedVideoId: targetLink.unifiedVideoId };
    }

    // Neither is grouped — create a fresh UnifiedVideo holding both. The
    // pairwise platform / creator / campaign checks above already validated
    // this pair. Clear any prior exclusion between them.
    const [a, b] = pair(postId, targetPostId);
    await tx.matchExclusion.deleteMany({
      where: { userId: ownerId, platformPostIdA: a, platformPostIdB: b },
    });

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
    if (err instanceof GroupValidationError) {
      return { invalid: true as const, message: err.message };
    }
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

  if ("invalid" in result) {
    return NextResponse.json({ error: result.message }, { status: 400 });
  }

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
