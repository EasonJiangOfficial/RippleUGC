/**
 * lib/editor/detach.ts — editor-departure recovery for the Ultra shared pool
 * (DE1). When an EDITOR / HEAD_EDITOR seat is removed from an org, any pool task
 * that editor still holds (CLAIMED) would otherwise be stranded forever: the
 * pool read hides CLAIMED rows, and the stale-nudge sweep would keep notifying
 * an editor who has LEFT the org. This detaches those tasks back into the pool
 * so a new editor can re-accept cleanly.
 *
 * Runs INSIDE the caller's transaction (removeTeamMember's tx) so the seat
 * delete + the task reopen commit atomically. MONEY-FREE: only workflow state +
 * editor accountability stamps + break closure are ever written; no accumulator
 * (editNetMs / editBreakCount) is changed — the departed editor's partial round
 * is neither credited nor discarded, and the next editor accumulates on top.
 */
import { lockEditPostRow, type EditLockTx } from "@/lib/editor/locked-post";
import { EDIT_TASK_STATUS, NOT_STARTED, IN_PROGRESS } from "@/lib/editor/pool";

export interface DetachSummary {
  /** CLAIMED tasks reopened AVAILABLE for the departed editor in this org. */
  readonly reopenedTasks: number;
  /** Linked posts reset IN_PROGRESS → NOT_STARTED so a new editor self-starts. */
  readonly resetPosts: number;
  /** Open breaks closed (endedAt = now) on those posts. */
  readonly closedBreaks: number;
}

/**
 * Reopen every CLAIMED task the editor `userId` holds in org `brandId` back to
 * AVAILABLE and reset each linked post's editor session so a new editor can pick
 * it up. The revision note is PRESERVED so the WHY survives the hand-off. Any
 * open EditBreak on those posts is closed first (under the per-post write lock so
 * a concurrent FINISH/submit can't interleave). Idempotent: an editor with no
 * CLAIMED tasks in the org is a no-op.
 */
export async function detachEditorFromOrg(
  tx: EditLockTx,
  userId: string,
  brandId: string,
): Promise<DetachSummary> {
  const claimed = await tx.editTask.findMany({
    where: {
      editorUserId: userId,
      brandId,
      status: EDIT_TASK_STATUS.CLAIMED,
    },
    select: { id: true, scheduledPostId: true },
  });
  if (claimed.length === 0) {
    return { reopenedTasks: 0, resetPosts: 0, closedBreaks: 0 };
  }

  const now = new Date();
  let reopenedTasks = 0;
  let resetPosts = 0;
  let closedBreaks = 0;

  for (const task of claimed) {
    // Serialize the break-close + editor-field reset against any concurrent
    // terminal path on the same post (FINISH / pool submit both take this lock).
    const locked = await lockEditPostRow(tx, task.scheduledPostId);
    if (locked) {
      // Close any OPEN break to `now` (no accumulator change — the round restarts
      // fresh for the next editor).
      const closed = await tx.editBreak.updateMany({
        where: { scheduledPostId: task.scheduledPostId, endedAt: null },
        data: { endedAt: now },
      });
      closedBreaks += closed.count;

      // Reset the editor session ONLY while it is still IN_PROGRESS under the
      // departed editor, so a new editor re-accepts from a clean NOT_STARTED row.
      // Guarded on both fields so a post already re-claimed by someone else (or
      // already finished) is left untouched.
      if (locked.editorState === IN_PROGRESS && locked.editedByUserId === userId) {
        const reset = await tx.scheduledPost.updateMany({
          where: {
            id: task.scheduledPostId,
            editorState: IN_PROGRESS,
            editedByUserId: userId,
          },
          data: {
            editorState: NOT_STARTED,
            editStartedAt: null,
            editedByUserId: null,
          },
        });
        resetPosts += reset.count;
      }
    }

    // Reopen the task to AVAILABLE — PRESERVE revisionNote (the WHY survives).
    const reopened = await tx.editTask.updateMany({
      where: {
        id: task.id,
        status: EDIT_TASK_STATUS.CLAIMED,
        editorUserId: userId,
      },
      data: {
        status: EDIT_TASK_STATUS.AVAILABLE,
        editorUserId: null,
        claimedAt: null,
        lastNudgedAt: null,
      },
    });
    reopenedTasks += reopened.count;
  }

  return { reopenedTasks, resetPosts, closedBreaks };
}
