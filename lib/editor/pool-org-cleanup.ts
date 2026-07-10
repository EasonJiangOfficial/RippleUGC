/**
 * lib/editor/pool-org-cleanup.ts — the SHARED "a creator left / moved orgs" pool
 * teardown, run INSIDE the caller's transaction (org-move route + remove-creator)
 * so it commits atomically with the membership change.
 *
 * EditTask.brandId is denormalized from the campaign at MINT time and is NOT
 * cleared when the campaign's brand link is later cleared — so an org-move /
 * removal that only touches BrandMembership/campaigns leaves the creator's pool
 * tasks stamped with the OLD org. An old-org editor keeps seeing them in the pool
 * (lib/editor/pool-queue.ts filters purely on {brandId, status}) and, worse, can
 * still Uber-ACCEPT one — flipping the moved creator's post to EDITING stamped by
 * an editor who no longer manages them. This helper removes those stranded tasks.
 *
 * Two dispositions, matching how far the task got:
 *   - AVAILABLE (nobody claimed it): DELETE outright.
 *   - CLAIMED (an editor holds it): VOID it to DONE — the terminal state removes
 *     it from EVERY editor queue (the pool available + claimed buckets, the
 *     stale-nudge sweep, and the Drive ready-attach submit all target
 *     AVAILABLE|CLAIMED) — and RESET the linked post's editor state machine
 *     (editorState → NOT_STARTED, editStartedAt/editedByUserId → null) so the
 *     creator's new org can re-enter it cleanly (acceptEditTask only stamps a post
 *     whose editorState is NOT_STARTED). The voided row is KEPT (not deleted) as
 *     an accountability record of the old editor's partial work; the post is
 *     de-linked from the old org, so no duplicate re-mint is expected.
 *
 * SUBMITTED/DONE tasks are already past the editor and out of the pool queues —
 * left untouched.
 */
import type { Prisma } from "@prisma/client";
import { EDIT_TASK_STATUS, NOT_STARTED } from "@/lib/editor/pool";

export interface EditTaskCleanupResult {
  /** AVAILABLE pool tasks deleted. */
  readonly deletedAvailable: number;
  /** CLAIMED pool tasks voided (→ DONE) with their post reset. */
  readonly voidedClaimed: number;
}

/**
 * Void/delete a creator's OPEN pool tasks whose `brandId` matches the given
 * filter, resetting the linked posts of any CLAIMED ones.
 *
 * @param brandId Prisma filter for EditTask.brandId — pass a concrete org id to
 *   target ONE org (remove-creator: only the org being left), or `{ not: keepId }`
 *   to target every org EXCEPT the one being kept (org-move: everything but the
 *   new org). `{ not: null }` therefore targets all org-linked tasks (full detach).
 */
export async function cleanupCreatorPoolTasks(
  tx: Prisma.TransactionClient,
  params: {
    creatorUserId: string;
    brandId: Prisma.EditTaskWhereInput["brandId"];
  },
): Promise<EditTaskCleanupResult> {
  const { creatorUserId, brandId } = params;

  // VOID the CLAIMED ones first: capture their posts, flip the tasks DONE, then
  // reset the posts' editor stamps so a fresh org can re-drive them.
  const claimed = await tx.editTask.findMany({
    where: { creatorUserId, brandId, status: EDIT_TASK_STATUS.CLAIMED },
    select: { id: true, scheduledPostId: true },
  });
  if (claimed.length > 0) {
    await tx.editTask.updateMany({
      where: { id: { in: claimed.map((t) => t.id) } },
      data: { status: EDIT_TASK_STATUS.DONE },
    });
    await tx.scheduledPost.updateMany({
      where: { id: { in: claimed.map((t) => t.scheduledPostId) } },
      data: {
        editorState: NOT_STARTED,
        editStartedAt: null,
        editedByUserId: null,
      },
    });
  }

  // DELETE the AVAILABLE ones — never claimed, so nothing to preserve.
  const deleted = await tx.editTask.deleteMany({
    where: { creatorUserId, brandId, status: EDIT_TASK_STATUS.AVAILABLE },
  });

  return { deletedAvailable: deleted.count, voidedClaimed: claimed.length };
}
