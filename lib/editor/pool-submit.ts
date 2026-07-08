/**
 * lib/editor/pool-submit.ts — the SUBMIT contract for the Ultra editor pool
 * (Inc 6b), split out of pool.ts to keep each file focused. Re-exported from
 * `@/lib/editor/pool` so callers import from one barrel.
 */
import { prisma } from "@/lib/prisma";
import { planEditorTransition } from "@/lib/editor/workflow";
import {
  EDIT_TASK_STATUS,
  EDITING,
  NOT_STARTED,
  IN_PROGRESS,
  type PoolResult,
} from "@/lib/editor/pool";

/**
 * SUBMIT — the editor marks the cut done (uploaded to Drive READY). Guarded on
 * (status=CLAIMED, editorUserId=mine): count 0 → 403/404/409. On a win the task
 * flips SUBMITTED and the linked post is driven to FEEDBACK/DONE via the reused
 * planEditorTransition(FINISH) — self-starting first if a revision reset left it
 * at NOT_STARTED — so throughput credits THIS editor and the row becomes VA-
 * queue-eligible (fully reaches the queue once the Inc-8 READY import attaches
 * the video + flips status PENDING_APPROVAL).
 */
export async function submitEditTask(
  editTaskId: string,
  editorUserId: string,
): Promise<PoolResult> {
  const claim = await prisma.editTask.updateMany({
    where: {
      id: editTaskId,
      status: EDIT_TASK_STATUS.CLAIMED,
      editorUserId,
    },
    data: { status: EDIT_TASK_STATUS.SUBMITTED, submittedAt: new Date() },
  });
  if (claim.count === 0) {
    const task = await prisma.editTask.findUnique({
      where: { id: editTaskId },
      select: { id: true, status: true, editorUserId: true },
    });
    if (!task) return { ok: false, status: 404, message: "Task not found." };
    if (task.editorUserId !== editorUserId) {
      return { ok: false, status: 403, message: "This task is not assigned to you." };
    }
    return { ok: false, status: 409, message: "Task is no longer in progress." };
  }

  const task = await prisma.editTask.findUnique({
    where: { id: editTaskId },
    select: { scheduledPostId: true },
  });
  if (task) {
    await driveSubmitPostToFeedback(task.scheduledPostId, editorUserId).catch(() => {});
  }
  return { ok: true };
}

/**
 * Drive the linked post to FEEDBACK/DONE on submit. Self-starts (stamps
 * editStartedAt) if a revision reset left it NOT_STARTED, then applies the
 * reused planEditorTransition(FINISH) as a compare-and-set so a concurrent
 * submit can't double-stamp editDoneAt.
 */
async function driveSubmitPostToFeedback(
  scheduledPostId: string,
  editorUserId: string,
): Promise<void> {
  const now = new Date();
  const post = await prisma.scheduledPost.findUnique({
    where: { id: scheduledPostId },
    select: { editorState: true, creativePhase: true, editStartedAt: true },
  });
  if (!post) return;

  let editorState = post.editorState;
  if (editorState === NOT_STARTED && post.creativePhase === EDITING) {
    const started = await prisma.scheduledPost.updateMany({
      where: { id: scheduledPostId, editorState: NOT_STARTED, creativePhase: EDITING },
      data: {
        editorState: IN_PROGRESS,
        editStartedAt: post.editStartedAt ?? now,
        editedByUserId: editorUserId,
      },
    });
    if (started.count > 0) editorState = IN_PROGRESS;
  }

  const plan = planEditorTransition(
    { editorState, creativePhase: post.creativePhase },
    "FINISH",
    { now, editorUserId },
  );
  if (!plan.ok || plan.idempotent) return;

  await prisma.scheduledPost.updateMany({
    where: { id: scheduledPostId, editorState, creativePhase: EDITING },
    data: plan.patch,
  });
}
