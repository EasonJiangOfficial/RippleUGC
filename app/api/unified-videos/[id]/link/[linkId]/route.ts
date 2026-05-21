/**
 * DELETE /api/unified-videos/[id]/link/[linkId] — manually unlink a PlatformPost
 *
 * Also creates MatchExclusion entries so the automated matcher won't re-link.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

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

  // Create MatchExclusion pairs between the removed post and all remaining posts
  const remainingPosts = uv.links
    .filter((l) => l.id !== linkId)
    .map((l) => l.platformPostId);

  await prisma.$transaction([
    // Remove the link
    prisma.unifiedVideoLink.delete({ where: { id: linkId } }),
    // Add exclusions so the matcher doesn't re-link
    ...remainingPosts.map((otherPostId) => {
      const [a, b] =
        linkToRemove.platformPostId < otherPostId
          ? [linkToRemove.platformPostId, otherPostId]
          : [otherPostId, linkToRemove.platformPostId];
      return prisma.matchExclusion.upsert({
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
    }),
  ]);

  // If only 1 post remains, delete the group entirely
  if (remainingPosts.length <= 1) {
    await prisma.unifiedVideo.delete({ where: { id } });
    return NextResponse.json({ deleted: true, groupRemoved: true });
  }

  return NextResponse.json({ deleted: true, groupRemoved: false });
}
