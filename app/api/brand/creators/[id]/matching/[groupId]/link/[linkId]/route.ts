/**
 * DELETE /api/brand/creators/[id]/matching/[groupId]/link/[linkId] — brand
 * removes ONE post from a creator's UnifiedVideo group (per-post unmatch in
 * the match panel).
 *
 * Brand-side mirror of DELETE /api/unified-videos/[id]/link/[linkId] with
 * BRAND authz: requireBrandSession + the creator must be a member of the
 * brand's program + the group must be the creator's with every member on the
 * brand's campaigns (fail closed, 404 — no existence leak).
 *
 * Semantics are identical to the creator route:
 *  - MatchExclusion rows are upserted between the removed post and every
 *    remaining member so the auto-matcher won't silently re-link the pair.
 *    They are written under the CREATOR's userId (the group owner) — the
 *    per-creator auto-matcher only honors exclusions stored under that id
 *    (same convention as /api/brand/posts/[id]/unmatch).
 *  - The group's links are RE-COUNTED inside the transaction after the
 *    delete, and the group dissolves when ≤1 remain — the dissolve decision
 *    never trusts the stale pre-read count (two concurrent per-post DELETEs
 *    on a 3-post group would otherwise both skip dissolution).
 *  - A concurrent delete of the same link (P2025) is tolerated; group
 *    dissolution uses deleteMany so a concurrent dissolve doesn't throw.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { guardBrandMatchingCreator } from "../../../_guard";

type Params = {
  params: Promise<{ id: string; groupId: string; linkId: string }>;
};

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId, groupId, linkId } = await params;
  const guard = await guardBrandMatchingCreator(brandId!, creatorId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // The group must be the creator's, and (fail closed) every member must be
  // on the brand's campaigns — a foreign or cross-brand group is a 404.
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id: groupId },
    include: {
      links: {
        include: {
          platformPost: {
            select: {
              connectedAccount: {
                select: {
                  campaignId: true,
                  campaign: { select: { brandId: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (
    !uv ||
    uv.userId !== creatorId ||
    uv.links.some(
      (l) => l.platformPost.connectedAccount.campaign?.brandId !== guard.brandId,
    )
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const linkToRemove = uv.links.find((l) => l.id === linkId);
  if (!linkToRemove) {
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }

  // Post ids of every OTHER member at read time — the exclusion set. An
  // exclusion against a member that a concurrent unmatch also removes is
  // harmless (it just bars a pair that's no longer grouped anyway).
  const remainingPosts = uv.links
    .filter((l) => l.id !== linkId)
    .map((l) => l.platformPostId);

  const groupRemoved = await prisma.$transaction(async (tx) => {
    // delete() throws P2025 if the row is already gone — a concurrent DELETE
    // of the same link. Treat that as "nothing to do" and fall through to
    // the post-delete count so the group is still dissolved if needed.
    try {
      await tx.unifiedVideoLink.delete({ where: { id: linkId } });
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

    // Stop the auto-matcher from re-linking — exclusions belong to the
    // CREATOR (the group owner), the id the per-creator matcher checks.
    for (const otherPostId of remainingPosts) {
      const [a, b] =
        linkToRemove.platformPostId < otherPostId
          ? [linkToRemove.platformPostId, otherPostId]
          : [otherPostId, linkToRemove.platformPostId];
      await tx.matchExclusion.upsert({
        where: {
          userId_platformPostIdA_platformPostIdB: {
            userId: creatorId,
            platformPostIdA: a,
            platformPostIdB: b,
          },
        },
        create: {
          userId: creatorId,
          platformPostIdA: a,
          platformPostIdB: b,
        },
        update: {},
      });
    }

    // Fresh count AFTER the delete — a match needs ≥2 posts, so a group that
    // has dropped to 0 or 1 links is dissolved here.
    const remainingCount = await tx.unifiedVideoLink.count({
      where: { unifiedVideoId: groupId },
    });
    if (remainingCount <= 1) {
      await tx.unifiedVideo.deleteMany({ where: { id: groupId } });
      return true;
    }
    return false;
  });

  return NextResponse.json({ deleted: true, groupRemoved });
}
