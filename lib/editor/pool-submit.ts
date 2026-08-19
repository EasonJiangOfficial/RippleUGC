/**
 * lib/editor/pool-submit.ts — the SUBMIT contract for the Ultra editor pool
 * (Inc 6b), split out of pool.ts to keep each file focused. Re-exported from
 * `@/lib/editor/pool` so callers import from one barrel.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { planEditorTransition } from "@/lib/editor/workflow";
import { computeSessionNetMs } from "@/lib/editor/breaks";
import {
  lockEditPostRow,
  closeAndSummarizeSessionBreaks,
} from "@/lib/editor/locked-post";
import {
  EDIT_TASK_STATUS,
  EDITING,
  NOT_STARTED,
  IN_PROGRESS,
  type PoolResult,
} from "@/lib/editor/pool";

type Tx = Prisma.TransactionClient;

/** User-facing 409 for a post that can no longer be driven to Feedback. */
const POST_NOT_SUBMITTABLE = "This video is no longer in a submittable state.";

/** Post states used by the FEEDBACK normalization below (String columns). */
const FEEDBACK = "FEEDBACK";
const DONE = "DONE";

/**
 * A control-flow sentinel used to unwind the submit `$transaction`. Throwing it
 * rolls the whole transaction back (no partial write) and carries the HTTP
 * status the route should surface. Any OTHER throw is a genuine error and
 * propagates unchanged.
 */
class SubmitAbort extends Error {
  constructor(
    readonly status: 403 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "SubmitAbort";
  }
}

/**
 * SUBMIT — the editor marks the cut done (uploaded to Drive READY). ATOMIC: the
 * task flip (CLAIMED→SUBMITTED) and the linked post's drive to FEEDBACK/DONE
 * happen inside ONE `$transaction`, so the outcome is all-or-nothing — either
 * {EditTask SUBMITTED AND post FEEDBACK/DONE} or NEITHER. Never leaves a
 * SUBMITTED task behind a post that failed to advance.
 *
 * Guarded on (id, status=CLAIMED, editorUserId=mine, brandId=my-org):
 *   - a cross-org id (brandId mismatch) or missing id → 404 (no existence leak),
 *   - a task claimed by another editor → 403,
 *   - a task no longer CLAIMED (already submitted / wrong state) → 409,
 *   - a linked post that `planEditorTransition(FINISH)` rejects → 409, and the
 *     SUBMITTED flip is rolled back so the task stays CLAIMED.
 *
 * `brandIds` is threaded from `requireEditor()` — EVERY seat the editor holds,
 * so a multi-seat editor can never submit a task that lives in an org they hold
 * NO seat in, even if their own id happens to hold the claim. It is a list and
 * not the single acting org on purpose: an editor who claimed in their platform
 * seat and later gained a brand seat must still be able to deliver the claim
 * they already hold.
 *
 * ⛔ THIS IS A DELIVERY DOOR. It deliberately does NOT read `editorsExclusive`
 * (lib/editor/exclusivity.ts). Work already in flight finishes and is paid —
 * an org switching exclusivity on must never strand a CLAIMED task.
 */
export async function submitEditTask(
  editTaskId: string,
  editorUserId: string,
  brandIds: readonly string[],
): Promise<PoolResult> {
  try {
    await prisma.$transaction(async (tx) => {
      const now = new Date();
      // (a) The atomic claim — org- AND owner-scoped compare-and-set.
      const claim = await tx.editTask.updateMany({
        where: {
          id: editTaskId,
          status: EDIT_TASK_STATUS.CLAIMED,
          editorUserId,
          brandId: { in: [...brandIds] },
        },
        data: { status: EDIT_TASK_STATUS.SUBMITTED, submittedAt: now },
      });
      if (claim.count === 0) {
        throw await classifyClaimMiss(tx, editTaskId, editorUserId, brandIds);
      }

      // (b) Drive the linked post to FEEDBACK/DONE in the SAME transaction. A
      // rejection here throws → the SUBMITTED flip above rolls back.
      const link = await tx.editTask.findUnique({
        where: { id: editTaskId },
        select: { scheduledPostId: true },
      });
      if (!link) throw new SubmitAbort(404, "Task not found.");
      await driveSubmitPostToFeedback(tx, link.scheduledPostId, editorUserId, now);
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof SubmitAbort) {
      return { ok: false, status: err.status, message: err.message };
    }
    throw err;
  }
}

/**
 * Explain a claim miss WITHOUT leaking cross-org existence. The lookup is
 * brand-scoped, so an out-of-org id looks identical to a missing one (404).
 * In-org: a task owned by someone else → 403; otherwise it is simply no longer
 * CLAIMED → 409.
 */
async function classifyClaimMiss(
  tx: Tx,
  editTaskId: string,
  editorUserId: string,
  brandIds: readonly string[],
): Promise<SubmitAbort> {
  const task = await tx.editTask.findFirst({
    where: { id: editTaskId, brandId: { in: [...brandIds] } },
    select: { editorUserId: true },
  });
  if (!task) return new SubmitAbort(404, "Task not found.");
  if (task.editorUserId !== editorUserId) {
    return new SubmitAbort(403, "This task is not assigned to you.");
  }
  return new SubmitAbort(409, "Task is no longer in progress.");
}

/**
 * Drive the linked post to FEEDBACK/DONE on submit, inside the caller's
 * transaction. Self-starts (stamps editStartedAt) if a revision reset left it
 * NOT_STARTED, then applies the reused `planEditorTransition(FINISH)` as a
 * compare-and-set that MUST match exactly one row. A rejected plan or a missed
 * compare-and-set throws `SubmitAbort(409)` so the whole submit rolls back —
 * the post-update failure is never swallowed.
 *
 * F1/F2 (post-#714 audit): all accounting runs against the LOCKED, authoritative
 * row (`lockEditPostRow`) — never the initial stale select — and the finish
 * closes open breaks + accumulates net-time so `editNetMs` / `editBreakCount`
 * grow instead of being written as 0. The FEEDBACK normalizer runs the SAME
 * close+accumulate path so a phase-drifted row is not a second bypass. The
 * ScheduledPost lock is taken AFTER the caller's EditTask claim, preserving the
 * EditTask -> ScheduledPost order the deadlock-recovery contract relies on.
 */
async function driveSubmitPostToFeedback(
  tx: Tx,
  scheduledPostId: string,
  editorUserId: string,
  now: Date,
): Promise<void> {
  const locked = await lockEditPostRow(tx, scheduledPostId);
  if (!locked) throw new SubmitAbort(409, POST_NOT_SUBMITTABLE);

  let editorState: string = locked.editorState;
  // After a self-start the effective session start is the value we stamped, not
  // the (null) pre-select — use it for both the break filter and the net.
  let sessionStartedAt: Date | null = locked.editStartedAt;
  if (editorState === NOT_STARTED && locked.creativePhase === EDITING) {
    const startStamp = locked.editStartedAt ?? now;
    const started = await tx.scheduledPost.updateMany({
      where: { id: scheduledPostId, editorState: NOT_STARTED, creativePhase: EDITING },
      data: {
        editorState: IN_PROGRESS,
        editStartedAt: startStamp,
        editedByUserId: editorUserId,
      },
    });
    if (started.count > 0) {
      editorState = IN_PROGRESS;
      sessionStartedAt = startStamp;
    }
  }

  // Verdict only (ok / idempotent / reject) — independent of break accounting.
  const verdict = planEditorTransition(
    { editorState, creativePhase: locked.creativePhase },
    "FINISH",
    { now, editorUserId },
  );
  if (!verdict.ok) {
    // Post already at FEEDBACK but editorState never reached DONE (a drive
    // import / creator-side flow advanced the phase mid-edit): the work product
    // already progressed past editing, so submit COMMITS idempotently and
    // normalizes editorState → DONE — a 409 here would wedge the task forever
    // (un-submittable, un-releasable). Codex re-gate finding #3. F2: this branch
    // must ALSO close + account breaks, else it is a second net-time bypass.
    if (locked.creativePhase === FEEDBACK) {
      const { closedMs, closedCount } = await closeAndSummarizeSessionBreaks(
        tx,
        scheduledPostId,
        sessionStartedAt,
        now,
      );
      const sessionNetMs = computeSessionNetMs(sessionStartedAt, now, closedMs);
      const normalized = await tx.scheduledPost.updateMany({
        where: { id: scheduledPostId, creativePhase: FEEDBACK, editorState },
        data: {
          editorState: DONE,
          editDoneAt: now,
          editedByUserId: editorUserId,
          editNetMs: locked.editNetMs + sessionNetMs,
          editBreakCount: locked.editBreakCount + closedCount,
        },
      });
      if (normalized.count !== 1) throw new SubmitAbort(409, POST_NOT_SUBMITTABLE);
      return;
    }
    throw new SubmitAbort(409, POST_NOT_SUBMITTABLE);
  }
  // Post already FEEDBACK/DONE — the task flip stands, nothing to re-stamp.
  if (verdict.idempotent) return;

  // Real EDITING → FEEDBACK/DONE finish: close breaks + accumulate net so the
  // running totals grow (the plan's patch adds sessionNet onto priorNet).
  const { closedMs, closedCount } = await closeAndSummarizeSessionBreaks(
    tx,
    scheduledPostId,
    sessionStartedAt,
    now,
  );
  const plan = planEditorTransition(
    {
      editorState,
      creativePhase: locked.creativePhase,
      editStartedAt: sessionStartedAt,
      editNetMs: locked.editNetMs,
      editBreakCount: locked.editBreakCount,
    },
    "FINISH",
    { now, editorUserId, sessionBreakMs: closedMs, sessionBreakCount: closedCount },
  );
  if (!plan.ok || plan.idempotent) throw new SubmitAbort(409, POST_NOT_SUBMITTABLE);

  const applied = await tx.scheduledPost.updateMany({
    where: { id: scheduledPostId, editorState, creativePhase: EDITING },
    data: plan.patch,
  });
  // A concurrent submit that beat us (or a phase drift) → not exactly one row.
  if (applied.count !== 1) throw new SubmitAbort(409, POST_NOT_SUBMITTABLE);
}
