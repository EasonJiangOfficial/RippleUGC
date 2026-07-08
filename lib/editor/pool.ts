/**
 * lib/editor/pool.ts — the ULTRA shared editor POOL core contracts (Inc 6b,
 * ultra-workflow-v2.md §1 / §5.x).
 *
 * The ADDITIVE Ultra layer on top of the per-creator EditorAssignment flow —
 * non-Ultra editing is untouched. Four pure-ish mutations, each an ATOMIC
 * compare-and-set (the same style as app/api/editor/videos/[id] + VaWarmupTask):
 *
 *   mintEditTask               RAW-arrival hook → one AVAILABLE task per Ultra
 *                              script row, idempotent on `scheduledPostId`.
 *   acceptEditTask             Uber-ACCEPT: AVAILABLE + null → CLAIMED (409 on a
 *                              lost race). Also enters the linked post into
 *                              EDITING/IN_PROGRESS (Ultra has no FILMING→HAND_OFF
 *                              click) so the START stamps light up analytics.
 *   submitEditTask             CLAIMED + mine → SUBMITTED; drives the post to
 *                              FEEDBACK/DONE (reuses planEditorTransition FINISH)
 *                              so it reaches the VA approval queue.
 *   reopenEditTaskForRevision  VA NEEDS_CHANGES → re-open the task carrying the
 *                              revisionNote + bumped editRevisionCount.
 *
 * MONEY-FREE: only workflow state + accountability stamps are ever written.
 * lib-only: safe to import from both Next.js routes and the worker.
 */
import { prisma } from "@/lib/prisma";

export { submitEditTask } from "@/lib/editor/pool-submit";

export const EDIT_TASK_STATUS = {
  AVAILABLE: "AVAILABLE",
  CLAIMED: "CLAIMED",
  SUBMITTED: "SUBMITTED",
  DONE: "DONE",
} as const;

export type EditTaskStatus =
  (typeof EDIT_TASK_STATUS)[keyof typeof EDIT_TASK_STATUS];

export const EDITING = "EDITING";
export const NOT_STARTED = "NOT_STARTED";
export const IN_PROGRESS = "IN_PROGRESS";

export type PoolResult =
  | { ok: true }
  | { ok: false; status: 403 | 404 | 409; message: string };

/** Display code for a pool row: `RUGC-<6 chars of postId>` (Inc-8 canonical). */
export function rugcCode(scheduledPostId: string): string {
  return `RUGC-${scheduledPostId.slice(0, 6).toUpperCase()}`;
}

export interface MintResult {
  readonly created: boolean;
  readonly editTaskId: string | null;
}

/**
 * Idempotently mint an AVAILABLE pool task for an Ultra script row. Loads the
 * row to snapshot creator/campaign/brand, then creates the 1:1 task. A re-poll
 * of the same row collides on the `scheduledPostId` unique index → P2002 → a
 * no-op (created:false). Never throws on the duplicate path.
 */
export async function mintEditTask(
  scheduledPostId: string,
): Promise<MintResult> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: scheduledPostId },
    select: {
      id: true,
      userId: true,
      campaignId: true,
      editRevisionCount: true,
      campaign: { select: { brandId: true } },
    },
  });
  if (!post) return { created: false, editTaskId: null };

  try {
    const created = await prisma.editTask.create({
      data: {
        scheduledPostId: post.id,
        creatorUserId: post.userId,
        campaignId: post.campaignId,
        brandId: post.campaign?.brandId ?? null,
        status: EDIT_TASK_STATUS.AVAILABLE,
        editRevisionCount: post.editRevisionCount,
      },
      select: { id: true },
    });
    return { created: true, editTaskId: created.id };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { created: false, editTaskId: null };
    }
    throw err;
  }
}

export interface AcceptedTask {
  readonly ok: true;
  readonly scheduledPostId: string;
  readonly creatorUserId: string;
}

/**
 * Uber-ACCEPT — the atomic claim. `updateMany` guarded on
 * (status=AVAILABLE, editorUserId=null, brandId=actingOrg): count 0 means the
 * task was already claimed by another editor OR is out of the editor's org
 * (IDOR) OR does not exist → 409/404. On a win, the linked post enters
 * EDITING/IN_PROGRESS with the START stamps (editStartedAt + editedByUserId) so
 * the existing editor board + productivity analytics credit this editor.
 */
export async function acceptEditTask(
  editTaskId: string,
  editorUserId: string,
  brandId: string,
): Promise<AcceptedTask | { ok: false; status: 404 | 409; message: string }> {
  const now = new Date();
  const claim = await prisma.editTask.updateMany({
    where: {
      id: editTaskId,
      status: EDIT_TASK_STATUS.AVAILABLE,
      editorUserId: null,
      brandId,
    },
    data: {
      status: EDIT_TASK_STATUS.CLAIMED,
      editorUserId,
      claimedAt: now,
    },
  });
  if (claim.count === 0) {
    // Distinguish "gone" from "already claimed" without leaking cross-org ids.
    const exists = await prisma.editTask.findFirst({
      where: { id: editTaskId, brandId },
      select: { id: true },
    });
    return exists
      ? { ok: false, status: 409, message: "Another editor already claimed this task." }
      : { ok: false, status: 404, message: "Task not found." };
  }

  const task = await prisma.editTask.findUnique({
    where: { id: editTaskId },
    select: { scheduledPostId: true, creatorUserId: true },
  });
  if (!task) {
    return { ok: false, status: 404, message: "Task not found." };
  }

  // Enter the post into EDITING/IN_PROGRESS with the START stamps. Ultra rows
  // have no creator FILMING→HAND_OFF click, so accept IS the phase entry. A
  // re-claimed revision row is already EDITING; the guard on editorState
  // NOT_STARTED makes this a no-op if it somehow already moved.
  await prisma.scheduledPost
    .updateMany({
      where: { id: task.scheduledPostId, editorState: NOT_STARTED },
      data: {
        creativePhase: EDITING,
        editorState: IN_PROGRESS,
        editStartedAt: now,
        editedByUserId: editorUserId,
      },
    })
    .catch(() => ({ count: 0 }));

  return { ok: true, scheduledPostId: task.scheduledPostId, creatorUserId: task.creatorUserId };
}

/**
 * VA NEEDS_CHANGES re-open. UPSERT the pool task back into an actionable state
 * carrying the VA's note + the post's new editRevisionCount — routes to the
 * SAME editor (stays CLAIMED) when it had one, else re-opens AVAILABLE. Clears
 * submittedAt + lastNudgedAt so the stale sweep + queue treat it as fresh work.
 * Persists the WHY on the durable row (closes the Inc-4 ephemeral-note gap).
 */
export async function reopenEditTaskForRevision(
  scheduledPostId: string,
  note: string | null,
  revisionCount: number,
): Promise<void> {
  const existing = await prisma.editTask.findUnique({
    where: { scheduledPostId },
    select: { id: true, editorUserId: true },
  });

  if (!existing) {
    const post = await prisma.scheduledPost.findUnique({
      where: { id: scheduledPostId },
      select: {
        userId: true,
        campaignId: true,
        campaign: { select: { brandId: true } },
      },
    });
    if (!post) return;
    await prisma.editTask
      .create({
        data: {
          scheduledPostId,
          creatorUserId: post.userId,
          campaignId: post.campaignId,
          brandId: post.campaign?.brandId ?? null,
          status: EDIT_TASK_STATUS.AVAILABLE,
          revisionNote: note,
          editRevisionCount: revisionCount,
        },
      })
      .catch((err) => {
        if (!isUniqueViolation(err)) throw err;
      });
    return;
  }

  await prisma.editTask.update({
    where: { id: existing.id },
    data: {
      status: existing.editorUserId
        ? EDIT_TASK_STATUS.CLAIMED
        : EDIT_TASK_STATUS.AVAILABLE,
      revisionNote: note,
      editRevisionCount: revisionCount,
      submittedAt: null,
      lastNudgedAt: null,
    },
  });
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}
