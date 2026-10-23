/**
 * Map a settled publish outcome to the creativePhase the worker/retry path
 * should write. Full publish → POSTED; partial → ERROR; failures unchanged.
 */
import type { PostStatus, Prisma } from "@prisma/client";
import type { CreativePhase } from "./creative-phase";

export function creativePhaseForPublishOutcome(
  finalStatus: string,
): CreativePhase | undefined {
  if (finalStatus === "PUBLISHED") return "POSTED";
  if (finalStatus === "PARTIALLY_PUBLISHED") return "ERROR";
  return undefined;
}

/**
 * Write a post's settled publish status. Every settle path (worker, recovery
 * recompute, retry, Swello status sync and refusal) goes through here.
 *
 * Owner, 2026-10-17: "Once a post has gone up move the post to posted status
 * but dont force to be there, if the user tries to move it out that should be
 * allowed". So the phase moves only on the TRANSITION into PUBLISHED (POSTED)
 * or PARTIALLY_PUBLISHED (ERROR): a compare-and-set on the previous status, in
 * the same statement that writes the status. A later tick, recompute or retry
 * that settles the SAME status again matches no row and leaves the phase the
 * creator chose alone.
 *
 * Returns the phase written, or undefined when none was (for the realtime event).
 */
export async function writeSettledPostStatus(
  db: Pick<Prisma.TransactionClient, "scheduledPost">,
  id: string,
  status: PostStatus,
): Promise<CreativePhase | undefined> {
  const creativePhase = creativePhaseForPublishOutcome(status);
  if (!creativePhase) {
    await db.scheduledPost.update({ where: { id }, data: { status } });
    return undefined;
  }
  const moved = await db.scheduledPost.updateMany({
    where: { id, status: { not: status } },
    data: { status, creativePhase },
  });
  return moved.count > 0 ? creativePhase : undefined;
}
