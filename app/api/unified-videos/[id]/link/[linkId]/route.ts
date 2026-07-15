/**
 * DELETE /api/unified-videos/[id]/link/[linkId] — manually unlink a PlatformPost
 *
 * Also creates MatchExclusion entries so the automated matcher won't re-link.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  isBrandLockedOverride,
  BRAND_LOCKED_OVERRIDE_MESSAGE,
} from "@/lib/override-source";

/**
 * Thrown inside the dissolve transaction when the UNDER-LOCK re-check finds a
 * brand-locked member (money-safety, F3a): the pre-read guard alone is beatable
 * — a brand override can commit group-wide AFTER the pre-read and BEFORE the
 * dissolve, and unlinking would then split the brand amount into duplicate
 * standalone rows and double-pay. Surfaced as the same 403.
 */
class BrandLockedError extends Error {}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; linkId: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id, linkId } = await params;

  // Verify ownership via the unified video
  const uv = await prisma.unifiedVideo.findUnique({
    where: { id },
    include: { links: true },
  });
  if (!uv || uv.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const linkToRemove = uv.links.find((l) => l.id === linkId);
  if (!linkToRemove) {
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }

  // MONEY-SAFETY (override attribution round 4): the brand override route
  // (updateGroupUnderLock) writes the SAME manualEarningsOverride +
  // overrideSource="BRAND" onto EVERY member row of the group. Unlinking a
  // member dissolves (2→standalone) or shrinks the group, leaving each
  // now-standalone row STILL carrying the brand amount — finances AND the pay
  // cycle then pay that amount once PER row, DOUBLING (or more) the payout the
  // brand decided. Refuse a creator unlink whenever ANY member is brand-locked;
  // the creator must ask the brand to change the amount first. (A brand reset
  // nulls the override on every member, unlocking the group.)
  const lockMembers = await prisma.unifiedVideoLink.findMany({
    where: { unifiedVideoId: id },
    select: {
      platformPost: {
        select: { manualEarningsOverride: true, overrideSource: true },
      },
    },
  });
  if (lockMembers.some((m) => isBrandLockedOverride(m.platformPost))) {
    return NextResponse.json(
      { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
      { status: 403 },
    );
  }

  // Post ids of every OTHER member at read time — used to write exclusions.
  // The exclusion set is intentionally based on the read snapshot: an
  // exclusion against a member that a concurrent unmatch also removes is
  // harmless (it just bars a pair that's no longer grouped anyway).
  const remainingPosts = uv.links
    .filter((l) => l.id !== linkId)
    .map((l) => l.platformPostId);

  // Remove the link + write exclusions, then RE-COUNT the group's links
  // inside the SAME transaction and dissolve from that fresh count. The
  // dissolve decision must NOT use the stale `remainingPosts.length`: two
  // concurrent per-post DELETEs on a 3-post group would each see 2 members
  // remaining and neither would dissolve — leaving an invalid 1-post group.
  // Counting post-delete inside the transaction makes the last delete the
  // one that dissolves, regardless of interleaving.
  let groupRemoved: boolean;
  try {
    groupRemoved = await prisma.$transaction(async (tx) => {
    // F3a TOCTOU (money-safety): re-check the brand lock UNDER the SAME
    // UnifiedVideo row lock the brand-override write (updateGroupUnderLock)
    // takes before it propagates the amount group-wide. The pre-read above is a
    // fast path only; a brand override that commits between it and this tx is
    // seen here and blocks the dissolve — otherwise the unlink would strand a
    // copy of the brand amount on every now-standalone row and double-pay.
    await tx.$queryRaw`
      SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${id} FOR UPDATE
    `;
    const lockedMembers = await tx.unifiedVideoLink.findMany({
      where: { unifiedVideoId: id },
      select: {
        platformPost: {
          select: { manualEarningsOverride: true, overrideSource: true },
        },
      },
    });
    if (lockedMembers.some((m) => isBrandLockedOverride(m.platformPost))) {
      throw new BrandLockedError();
    }
    // delete() throws P2025 if the row is already gone — a concurrent
    // DELETE of the same link. Treat that as "nothing to do" so the
    // caller still gets a clean response instead of an opaque 500.
    try {
      await tx.unifiedVideoLink.delete({ where: { id: linkId } });
    } catch (err) {
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === "P2025"
      ) {
        // Link already removed by a concurrent request — fall through to
        // the post-delete count so the group is still dissolved if needed.
      } else {
        throw err;
      }
    }

    // Add exclusions so the matcher doesn't re-link. Idempotent upsert.
    for (const otherPostId of remainingPosts) {
      const [a, b] =
        linkToRemove.platformPostId < otherPostId
          ? [linkToRemove.platformPostId, otherPostId]
          : [otherPostId, linkToRemove.platformPostId];
      await tx.matchExclusion.upsert({
        // Unique is now scoped to userId (architecture P1-7).
        where: {
          userId_platformPostIdA_platformPostIdB: {
            userId: userId!,
            platformPostIdA: a,
            platformPostIdB: b,
          },
        },
        create: {
          userId: userId!,
          platformPostIdA: a,
          platformPostIdB: b,
        },
        update: {},
      });
    }

    // Fresh count AFTER the delete — a match needs ≥2 posts, so a group
    // that has dropped to 0 or 1 links is dissolved here.
    const remainingCount = await tx.unifiedVideoLink.count({
      where: { unifiedVideoId: id },
    });
    if (remainingCount <= 1) {
      // deleteMany (not delete) so a concurrent dissolve that already
      // removed the group doesn't throw P2025.
      await tx.unifiedVideo.deleteMany({ where: { id } });
      return true;
    }
    return false;
    });
  } catch (err) {
    if (err instanceof BrandLockedError) {
      return NextResponse.json(
        { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
        { status: 403 },
      );
    }
    throw err;
  }

  return NextResponse.json({ deleted: true, groupRemoved });
}
