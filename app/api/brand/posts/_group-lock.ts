/**
 * Shared locked group-membership re-resolution for the brand per-post
 * mutation routes that propagate a flag/value to EVERY PlatformPost in a
 * cross-platform UnifiedVideo group (/irrelevant, /override).
 *
 * Race safety (Bugbot, PR #297): a guard's groupPostIds are a PRE-read — a
 * concurrent add-link can commit a new member between that read and the
 * updateMany, leaving a mixed group (the new member missing the write while
 * its siblings carry it). So inside the transaction we (1) lock the post row
 * (serializes with the create route's candidate-row locks), (2) re-read the
 * post's UnifiedVideo link and, when grouped, take the SAME UnifiedVideo
 * FOR UPDATE lock the add-link route holds while inserting, then (3) re-read
 * the member list under that lock. Whichever side commits first, the other
 * sees it: a link landing first is included in the sweep; a flag landing
 * first trips the link/create routes' in-tx flag re-checks (400).
 *
 * The member sweep is scoped to THIS brand's campaigns: a (corrupt/legacy)
 * cross-brand group must never let one brand write another brand's posts
 * — same fail-closed posture as guardBrandPost's pre-read.
 *
 * `scope.campaignId` narrows the sweep further to ONE deal. The override
 * route passes it: a group can span two deals of the SAME brand after a deal
 * rebind (until the nightly multi-deal repair splits it, and the repair skips
 * groups that carry an override), and pay reads each copy under its own deal,
 * so an override written to both deals' copies was paid once per deal.
 */
import { prisma } from "@/lib/prisma";

export async function updateGroupUnderLock(
  postId: string,
  brandId: string,
  apply: (
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    memberIds: string[],
  ) => Promise<{ count: number }>,
  scope: { campaignId?: string } = {},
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
          platformPost: {
            connectedAccount: {
              campaign: { brandId },
              ...(scope.campaignId ? { campaignId: scope.campaignId } : {}),
            },
          },
        },
        select: { platformPostId: true },
      });
      memberIds = members.map((m) => m.platformPostId);
    }
    return apply(tx, memberIds);
  });
}
