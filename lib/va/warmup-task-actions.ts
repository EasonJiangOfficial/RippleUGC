/**
 * lib/va/warmup-task-actions.ts — CLAIM + COMPLETE for the per-post
 * VaWarmupTask runsheet (ultra-workflow-v2.md §3). MIRRORS the atomic-guard
 * style of lib/va/warmup-actions.ts, but on the VaWarmupTask table (String
 * status "PENDING"|"DONE"|"MISSED", no `creatorUserId` column).
 *
 * DISTINCT from lib/va/warmup-actions.ts, which operates on the OLD daily
 * `WarmupTask` checklist (enum status, per-account). Kept separate so the two
 * read/write models never drift.
 *
 * SECURITY — DOUBLE scope (IDOR guard): every write's WHERE carries BOTH
 * `vaUserId` (the assigned VA, stamped at mint) AND
 * `scheduledPost.userId ∈ creatorIds` (requireVa's assignment scope). A VA can
 * never touch a task outside their assignment. `creatorIds.length === 0` → 404.
 *
 * RACE-SAFE: the status/claim precondition lives INSIDE the `updateMany` WHERE,
 * so a double-click / two-tab race matches 0 rows on the second write and 409s
 * — never a lost update or a double transition.
 *
 * MONEY-FREE: only warmup-task columns (claimedAt / status / completedAt) are
 * ever written.
 */
import { prisma } from "@/lib/prisma";

export type WarmupTaskActionResult =
  | { ok: true }
  | { ok: false; status: 404 | 409; message: string };

/** Load a VaWarmupTask within the VA's double scope, or null. */
async function loadScopedTask(
  taskId: string,
  vaUserId: string,
  creatorIds: readonly string[],
) {
  if (creatorIds.length === 0) return null;
  return prisma.vaWarmupTask.findFirst({
    where: {
      id: taskId,
      vaUserId,
      scheduledPost: { userId: { in: [...creatorIds] } },
    },
    select: { id: true, status: true, claimedAt: true },
  });
}

/**
 * CLAIM — PENDING & unclaimed → stamp `claimedAt` (status stays PENDING; the
 * claim is an optional in-progress marker so the MISSED sweep skips a task the
 * VA has picked up). Re-claiming an already-claimed task is a 409 no-op.
 */
export async function claimVaWarmupTask(
  taskId: string,
  vaUserId: string,
  creatorIds: readonly string[],
): Promise<WarmupTaskActionResult> {
  const task = await loadScopedTask(taskId, vaUserId, creatorIds);
  if (!task) return { ok: false, status: 404, message: "Task not found" };
  if (task.status !== "PENDING") {
    return { ok: false, status: 409, message: "Task is not claimable" };
  }
  if (task.claimedAt !== null) {
    return { ok: false, status: 409, message: "Task was already claimed" };
  }

  const res = await prisma.vaWarmupTask.updateMany({
    where: {
      id: taskId,
      vaUserId,
      status: "PENDING",
      claimedAt: null,
      scheduledPost: { userId: { in: [...creatorIds] } },
    },
    data: { claimedAt: new Date() },
  });
  if (res.count === 0) {
    return { ok: false, status: 409, message: "Task was already claimed" };
  }
  return { ok: true };
}

/**
 * COMPLETE — PENDING → DONE (stamps `completedAt`). Works whether or not the
 * task was first claimed (the runsheet lets a VA mark done directly). A second
 * complete matches 0 rows (status no longer PENDING) → 409 no-op.
 */
export async function completeVaWarmupTask(
  taskId: string,
  vaUserId: string,
  creatorIds: readonly string[],
): Promise<WarmupTaskActionResult> {
  const task = await loadScopedTask(taskId, vaUserId, creatorIds);
  if (!task) return { ok: false, status: 404, message: "Task not found" };
  if (task.status !== "PENDING") {
    return {
      ok: false,
      status: 409,
      message: "Task was already completed or missed",
    };
  }

  const res = await prisma.vaWarmupTask.updateMany({
    where: {
      id: taskId,
      vaUserId,
      status: "PENDING",
      scheduledPost: { userId: { in: [...creatorIds] } },
    },
    data: { status: "DONE", completedAt: new Date() },
  });
  if (res.count === 0) {
    return {
      ok: false,
      status: 409,
      message: "Task was already completed or missed",
    };
  }
  return { ok: true };
}
