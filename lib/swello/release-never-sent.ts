import { prisma } from "@/lib/prisma";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";

/**
 * Give a FAILED Boosted post that never reached Swello back to the ordinary
 * schedule path, so "pick a later time" can actually be done.
 *
 * Owner, 2026-10-16: rescheduling such a post answered "This post is managed by
 * its publishing provider." The PATCH gate lets a SWELLO_PENDING row take only
 * a cancel or planner-only edits, yet the pending sweep FAILs a too-late row
 * with a notice telling the creator to pick a later time. Nothing was ever sent
 * (no SwelloOperation), so Ripple still owns the row outright: clearing the
 * marker under the row lock lets the normal path re-check the 3-hour door and
 * the boosted slots, move FAILED -> SCHEDULED, and select and submit Swello
 * exactly as it does for a new Boosted post.
 *
 * Only a FAILED row: a failed request after the release leaves a FAILED post,
 * which publishes nowhere. Returns true when this call released the row.
 */
export async function releaseNeverSentPendingTransport(input: { scheduledPostId: string; userId: string }): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
    const sent = await tx.swelloOperation.count({ where: { scheduledPostId: input.scheduledPostId } });
    if (sent > 0) return false;
    const released = await tx.scheduledPost.updateMany({
      where: {
        id: input.scheduledPostId,
        userId: input.userId,
        status: "FAILED",
        publishTransport: SWELLO_PENDING_TRANSPORT,
        publishJobId: null,
        publishHandoff: null,
      },
      data: { publishTransport: null },
    });
    return released.count === 1;
  });
}
