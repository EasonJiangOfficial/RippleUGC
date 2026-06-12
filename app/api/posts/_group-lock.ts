/**
 * Creator-side locked group-membership re-resolution — the creator twin of
 * app/api/brand/posts/_group-lock.ts (kept SEPARATE on purpose: the brand
 * helper scopes its sweep to a campaignId, this one to the OWNING creator;
 * widening either would weaken the other's fail-closed posture).
 *
 * Used by per-post mutation routes that propagate a flag/value to EVERY
 * PlatformPost in the post's cross-platform UnifiedVideo group (the creator
 * /irrelevant route). Race safety mirrors the brand helper exactly: a
 * pre-read of the group can miss a concurrently-added member, so inside the
 * transaction we (1) lock the post row, (2) re-read its UnifiedVideo link
 * and, when grouped, take the SAME UnifiedVideo FOR UPDATE lock the add-link
 * route holds while inserting, then (3) re-read the member list under that
 * lock.
 *
 * The member sweep is scoped to the CREATOR'S OWN posts
 * (connectedAccount.userId) — a (corrupt/legacy) group spanning users must
 * never let one creator write another user's rows.
 */
import { prisma } from "@/lib/prisma";

export async function updateCreatorGroupUnderLock(
  postId: string,
  userId: string,
  apply: (
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    memberIds: string[],
  ) => Promise<{ count: number }>,
): Promise<{ count: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "PlatformPost" WHERE "id" = ${postId} FOR UPDATE
    `;
    const link = await tx.unifiedVideoLink.findUnique({
      where: { platformPostId: postId },
      select: { unifiedVideoId: true },
    });
    let memberIds = [postId];
    if (link) {
      await tx.$queryRaw`
        SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${link.unifiedVideoId} FOR UPDATE
      `;
      const members = await tx.unifiedVideoLink.findMany({
        where: {
          unifiedVideoId: link.unifiedVideoId,
          platformPost: { connectedAccount: { userId } },
        },
        select: { platformPostId: true },
      });
      memberIds = members.map((m) => m.platformPostId);
    }
    return apply(tx, memberIds);
  });
}
