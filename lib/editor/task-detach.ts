/**
 * lib/editor/task-detach.ts — editor-departure recovery for the Ultra shared
 * pool (DE1). When an EDITOR / HEAD_EDITOR seat LEAVES an org — either the seat
 * is removed OR its role is changed to a non-editor role — any pool task that
 * editor still holds (CLAIMED) would otherwise be stranded forever: the pool read
 * hides CLAIMED rows, and the stale-nudge sweep would keep notifying an editor
 * who no longer has editor access. This detaches those tasks back into the pool
 * so a new editor can re-accept cleanly.
 *
 * Runs INSIDE the caller's transaction (removeTeamMember's tx) so the seat
 * delete + the task reopen commit atomically. MONEY-FREE: only workflow state +
 * editor accountability stamps + break/net accumulators are ever written; these
 * feed productivity analytics (resolveEditDurationMs), NEVER payouts.
 *
 * (G4) The departed editor's partial round is CREDITED, not discarded: before
 * the stamps are nulled, this closes their open break and ACCUMULATES the
 * session's net editing time + closed-break count into editNetMs / editBreakCount
 * — the same `prior + session` contract FINISH uses (lib/editor/workflow.ts). Once
 * editStartedAt is nulled the elapsed round is unrecoverable, so it must be folded
 * in FIRST. The next editor then accumulates on top from their own start.
 *
 * (G5) LOCK ORDER: this takes the EditTask lock (the CLAIMED→AVAILABLE reopen)
 * BEFORE the ScheduledPost lock (lockEditPostRow), matching pool-submit's
 * EditTask→ScheduledPost order so the two paths can never deadlock on the same
 * (task, post) pair. (Its callers — removeTeamMember / changeRole — run in a plain
 * $transaction with no P2034 retry, so an inverted order would surface a 500.)
 */
import {
  lockEditPostRow,
  closeAndSummarizeSessionBreaks,
  type EditLockTx,
} from "@/lib/editor/locked-post";
import { computeSessionNetMs } from "@/lib/editor/breaks";
import { EDIT_TASK_STATUS, EDITING, NOT_STARTED, IN_PROGRESS } from "@/lib/editor/pool";

export interface DetachSummary {
  /** CLAIMED tasks reopened AVAILABLE for the departed editor in this org. */
  readonly reopenedTasks: number;
  /** Linked posts reset IN_PROGRESS → NOT_STARTED so a new editor self-starts. */
  readonly resetPosts: number;
  /** In-session closed breaks folded into the departed editor's editBreakCount. */
  readonly closedBreaks: number;
}

/**
 * Reopen every CLAIMED task the editor `userId` holds in org `brandId` back to
 * AVAILABLE and reset each linked post's editor session so a new editor can pick
 * it up. The revision note is PRESERVED so the WHY survives the hand-off. Before
 * the reset, the departed editor's open break is closed and their session's net
 * editing time + break count are ACCUMULATED into the post (G4) — under the
 * per-post write lock so a concurrent FINISH/submit can't interleave. Idempotent:
 * an editor with no CLAIMED tasks in the org is a no-op.
 *
 * `now` is injectable for deterministic tests (defaults to the wall clock).
 */
export async function detachEditorFromOrg(
  tx: EditLockTx,
  userId: string,
  brandId: string,
  now: Date = new Date(),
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

  let reopenedTasks = 0;
  let resetPosts = 0;
  let closedBreaks = 0;

  for (const task of claimed) {
    // (G5) EDITTASK LOCK FIRST — reopen CLAIMED → AVAILABLE (PRESERVE
    // revisionNote, the WHY survives). Taking the EditTask row lock before the
    // ScheduledPost lock below matches pool-submit's EditTask→ScheduledPost order
    // so the two paths can never deadlock on the same (task, post) pair.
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

    // ScheduledPost lock SECOND. Serialize the break-close + accumulate + reset
    // against any concurrent terminal path on the same post (FINISH / pool submit
    // both take this lock).
    const locked = await lockEditPostRow(tx, task.scheduledPostId);
    if (locked) {
      // Close the departed editor's OPEN break and measure this session's closed
      // breaks under the lock (always — so no orphan open break survives on the
      // reopened task).
      const { closedMs, closedCount } = await closeAndSummarizeSessionBreaks(
        tx,
        task.scheduledPostId,
        locked.editStartedAt,
        now,
      );
      closedBreaks += closedCount;

      // Reset the editor session ONLY while it is still IN_PROGRESS under the
      // departed editor, so a new editor re-accepts from a clean NOT_STARTED row.
      // Guarded on both fields so a post already re-claimed by someone else (or
      // already finished) is left untouched. creativePhase is pinned back to
      // EDITING so the reset post re-enters the pool in the phase a fresh accept
      // expects (accept guards on editorState=NOT_STARTED and drives EDITING) —
      // never left in a downstream phase the departed editor's session had moved.
      if (locked.editorState === IN_PROGRESS && locked.editedByUserId === userId) {
        // (G4) ACCUMULATE the departing session's net + break count BEFORE
        // nulling the stamps (mirrors FINISH's editNetMs = prior + sessionNet).
        // Once editStartedAt is nulled the elapsed round is unrecoverable.
        const sessionNet = computeSessionNetMs(locked.editStartedAt, now, closedMs);
        const reset = await tx.scheduledPost.updateMany({
          where: {
            id: task.scheduledPostId,
            editorState: IN_PROGRESS,
            editedByUserId: userId,
          },
          data: {
            creativePhase: EDITING,
            editorState: NOT_STARTED,
            editStartedAt: null,
            editedByUserId: null,
            editNetMs: locked.editNetMs + sessionNet,
            editBreakCount: locked.editBreakCount + closedCount,
          },
        });
        resetPosts += reset.count;
      }
    }
  }

  return { reopenedTasks, resetPosts, closedBreaks };
}
