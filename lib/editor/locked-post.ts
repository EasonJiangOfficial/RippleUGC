/**
 * lib/editor/locked-post.ts — the transaction-scoped serialization primitive for
 * the editor break/net-time state machine (post-#714 audit round, finding F1).
 *
 * EVERY terminal path that closes/counts breaks or accumulates net-time — the
 * route FINISH (app/api/editor/videos/[id]/route.ts), the pool submit
 * (lib/editor/pool-submit.ts), and the Drive READY attach
 * (lib/drive/ready-attach.ts) — MUST take the SAME per-post write lock BEFORE it
 * reads or writes any EditBreak row or accumulator. Without it, a PAUSE/RESUME
 * can interleave with a concurrent FINISH between the break close and the state
 * flip, leaving an orphan open break on a DONE row or double-/under-counting the
 * net.
 *
 * The lock is a `SELECT ... FOR UPDATE` on the ScheduledPost row (the same
 * primitive app/api/posts/_group-lock.ts uses). It is taken FIRST inside the
 * caller's `$transaction`; every other terminal path blocks on it until the
 * holder commits, so break accounting is strictly serialized per post.
 *
 * LOCK ORDER (preserved from the Inc-8 deadlock-recovery contract):
 *   - Drive attach:  ScheduledPost -> EditTask
 *   - pool submit:   EditTask -> ScheduledPost
 *   - task detach:   EditTask -> ScheduledPost  (G5 — reopen the task row FIRST,
 *                    then take this ScheduledPost lock; matches pool-submit so
 *                    detach vs. submit on the same (task, post) can't deadlock)
 * so this helper only ever adds the ScheduledPost lock; callers keep their
 * existing EditTask ordering. Drive attach's ScheduledPost->EditTask inversion
 * (its CAS-first order is pinned by unmodifiable tests) is the ONE case that
 * survives via the P2034/40P01 retry — see lib/db/tx-conflict.ts + lib/ultra/
 * ready-import-recovery.ts; detach has no such constraint, so it NORMALIZES
 * instead of retrying.
 *
 * MONEY-FREE: only workflow state + timestamps + break accumulators.
 */
import { Prisma } from "@prisma/client";
import { summarizeSessionBreaks } from "@/lib/editor/breaks";

/** The transaction client surface these helpers need (a `$transaction` tx). */
export type EditLockTx = Prisma.TransactionClient;

/** The authoritative, lock-held snapshot of a post's edit state. */
export interface LockedEditPost {
  id: string;
  publishTransport: string | null;
  editorState: string;
  creativePhase: string;
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
  plannedEditRequests?: ReadonlyArray<{ status: string }>;
  /** Base for this session's net at FINISH (null after a revision reset). */
  editStartedAt: Date | null;
  /** Preserved on an attach-only race (never overwritten with attach time). */
  editDoneAt: Date | null;
  /** ACCUMULATED net editing ms across every prior round. */
  editNetMs: number;
  /** ACCUMULATED closed-break count across every prior round. */
  editBreakCount: number;
  /** Snapshot stamped onto a break opened this round (pins it to the round). */
  editRevisionCount: number;
  /**
   * The editor who OWNS the active editing session (stamped at START / accept).
   * S12: PAUSE/RESUME/FINISH compare this LOCK-HELD value to the acting editor so
   * one editor can't drive another editor's live session. Null on an unstarted /
   * revision-reset row (unowned — the state machine gates those on its own).
   */
  editedByUserId: string | null;
}

/**
 * Take the ScheduledPost row's write lock (`SELECT ... FOR UPDATE`) and re-read
 * the authoritative edit fields under it. Returns `null` only if the row is gone.
 *
 * The raw lock is parameterized (never string-interpolated), mirroring
 * app/api/posts/_group-lock.ts.
 */
export async function lockEditPostRow(
  tx: EditLockTx,
  id: string,
): Promise<LockedEditPost | null> {
  // Row-level write lock FIRST — this is the point every terminal path
  // serializes on. Held until the enclosing transaction commits/rolls back.
  await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
  const row = await tx.scheduledPost.findUnique({
    where: { id },
    select: {
      id: true,
      publishTransport: true,
      editorState: true,
      creativePhase: true,
      editClaimDueAt: true, editDeliveryDueAt: true,
      plannedEditRequests: { select: { status: true } },
      editStartedAt: true,
      editDoneAt: true,
      editNetMs: true,
      editBreakCount: true,
      editRevisionCount: true,
      editedByUserId: true,
    },
  });
  return row;
}

/**
 * Close any OPEN break to `now`, then summarize this session's CLOSED breaks
 * (those that started at/after `sessionStartedAt`). PERSISTS the close, so it
 * must run under the post lock inside a transaction whose rollback would undo it
 * on a later failure. Used by the route FINISH and pool submit, which write the
 * accumulated net in the SAME transaction.
 */
export async function closeAndSummarizeSessionBreaks(
  tx: EditLockTx,
  scheduledPostId: string,
  sessionStartedAt: Date | null,
  now: Date,
): Promise<{ closedMs: number; closedCount: number }> {
  await tx.editBreak.updateMany({
    where: { scheduledPostId, endedAt: null },
    data: { endedAt: now },
  });
  const closed = await tx.editBreak.findMany({
    where: {
      scheduledPostId,
      endedAt: { not: null },
      ...(sessionStartedAt ? { startedAt: { gte: sessionStartedAt } } : {}),
    },
    select: { startedAt: true, endedAt: true },
  });
  const { closedMs, closedCount } = summarizeSessionBreaks(closed, sessionStartedAt);
  return { closedMs, closedCount };
}

/**
 * Summarize this session's break time WITHOUT persisting the close — an open
 * break is treated as if it closed at `now` (mirroring the route FINISH's
 * close-then-sum, computed purely). The Drive attach uses this BEFORE its
 * compare-and-set so the CAS-fails-then-abort path leaves the break table
 * untouched (nothing to roll back); the caller closes the open break AFTER a
 * successful CAS.
 */
export async function summarizeAttachSessionBreaks(
  tx: EditLockTx,
  scheduledPostId: string,
  sessionStartedAt: Date | null,
  now: Date,
): Promise<{ closedMs: number; closedCount: number }> {
  const breaks = await tx.editBreak.findMany({
    where: {
      scheduledPostId,
      ...(sessionStartedAt ? { startedAt: { gte: sessionStartedAt } } : {}),
    },
    select: { startedAt: true, endedAt: true },
  });
  const simulated = breaks.map((b) =>
    b.endedAt ? b : { startedAt: b.startedAt, endedAt: now },
  );
  return summarizeSessionBreaks(simulated, sessionStartedAt);
}

/** Linked legacy mutations serialize with publishing authorization on Post first.
 * Standalone requests have no post and remain on their existing workflow. */
export const EDIT_TRANSPORT_REFUSAL = "This post is managed by its publishing workflow and cannot be changed here.";

export async function lockLegacyEditorPost(
  tx: EditLockTx, id: string, creatorUserId: string | null,
): Promise<boolean> {
  await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
  const row = await tx.scheduledPost.findUnique({
    where: { id }, select: { userId: true, publishTransport: true, status: true },
  });
  // Cancellation takes this same row lock. Re-read status only after the lock
  // so a create that was waiting behind cancellation cannot charge credits or
  // attach a new editor request to the now-terminal post.
  return !!row && row.status !== "CANCELLED" && row.publishTransport === null &&
    creatorUserId !== null && row.userId === creatorUserId;
}
