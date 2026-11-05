/**
 * Creator-side locked group-membership re-resolution — the creator twin of
 * app/api/brand/posts/_group-lock.ts (kept SEPARATE on purpose: the brand
 * helper scopes its sweep to a campaignId, this one to the OWNING creator;
 * widening either would weaken the other's fail-closed posture).
 *
 * Used by per-post mutation routes that propagate a flag/value to EVERY
 * PlatformPost in the post's cross-platform UnifiedVideo group (the creator
 * /irrelevant route). Race safety and THE LOCK ORDER mirror the brand helper
 * exactly: inside the transaction we (1) take the post's UnifiedVideo
 * FOR UPDATE lock (the one the add-link routes hold while inserting), (2)
 * re-read the member list under it, (3) lock the PlatformPost rows ordered by
 * id, then write. A post that moved group meanwhile retries once.
 *
 * The member sweep is scoped to the CREATOR'S OWN posts
 * (connectedAccount.userId) — a (corrupt/legacy) group spanning users must
 * never let one creator write another user's rows.
 */
import { prisma } from "@/lib/prisma";
import { retryOnceOnTxConflict, RetryTxSignal } from "@/lib/db/tx-conflict";

export async function updateCreatorGroupUnderLock(
  postId: string,
  userId: string,
  apply: (
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    memberIds: string[],
  ) => Promise<{ count: number }>,
): Promise<{ count: number }> {
  // THE LOCK ORDER (see app/api/brand/posts/_group-lock.ts): UnifiedVideo
  // FIRST, then the PlatformPost rows ordered by id, then re-read and write.
  return retryOnceOnTxConflict(() =>
    prisma.$transaction(async (tx) => {
      const before = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: postId },
        select: { unifiedVideoId: true },
      });
      if (before) {
        await tx.$queryRaw`
          SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${before.unifiedVideoId} FOR UPDATE
        `;
      }
      const link = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: postId },
        select: { unifiedVideoId: true },
      });
      // Moved to (or out of) a group since the read above: never lock a
      // second group out of order — retry once with the right lock.
      if ((link?.unifiedVideoId ?? null) !== (before?.unifiedVideoId ?? null)) {
        throw new RetryTxSignal();
      }
      let memberIds = [postId];
      if (link) {
        const members = await tx.unifiedVideoLink.findMany({
          where: {
            unifiedVideoId: link.unifiedVideoId,
            platformPost: { connectedAccount: { userId } },
          },
          select: { platformPostId: true },
        });
        memberIds = members.map((m) => m.platformPostId);
      }
      const lockIds = [...new Set([postId, ...memberIds])].sort();
      await tx.$queryRaw`
        SELECT "id" FROM "PlatformPost" WHERE "id" = ANY(${lockIds}) ORDER BY "id" FOR UPDATE
      `;
      return apply(tx, memberIds);
    }),
  );
}
