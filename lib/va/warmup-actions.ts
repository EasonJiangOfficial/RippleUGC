/**
 * VA warmup-task mutations — the CLAIM and COMPLETE transitions, with
 * assignment scoping + atomic status guards shared by the two POST routes.
 *
 * SECURITY: every mutation is double-scoped. The caller passes the acting VA's
 * `vaUserId` and assignment-scoped `creatorIds` (from requireVa). A task is only
 * ever touched when its `creatorUserId ∈ creatorIds` — a VA can never claim or
 * complete a task for a creator they aren't assigned to (IDOR guard).
 *
 * The status transition is enforced INSIDE the write via `updateMany({ where:
 * { ...scope, status: <expected> } })`, so a lost-update race (two tabs, double
 * click) can't skip a state — the second write matches 0 rows and 409s.
 *
 * MONEY-FREE by construction: only warmup-task columns are written.
 */
import { prisma } from "@/lib/prisma";

export type WarmupActionResult =
  | { ok: true }
  | { ok: false; status: 404 | 409; message: string };

/** Load a task within the VA's assignment scope, or null. */
async function loadScopedTask(taskId: string, creatorIds: readonly string[]) {
  if (creatorIds.length === 0) return null;
  return prisma.warmupTask.findFirst({
    where: { id: taskId, creatorUserId: { in: [...creatorIds] } },
    select: { id: true, status: true },
  });
}

/**
 * PENDING → CLAIMED. Stamps the acting VA + claimedAt. The task must be in the
 * VA's assignment scope and currently PENDING.
 */
export async function claimWarmupTask(
  taskId: string,
  vaUserId: string,
  creatorIds: readonly string[],
): Promise<WarmupActionResult> {
  const task = await loadScopedTask(taskId, creatorIds);
  if (!task) return { ok: false, status: 404, message: "Task not found" };
  if (task.status !== "PENDING") {
    return { ok: false, status: 409, message: "Task is not claimable" };
  }

  const res = await prisma.warmupTask.updateMany({
    where: { id: taskId, creatorUserId: { in: [...creatorIds] }, status: "PENDING" },
    data: { status: "CLAIMED", vaUserId, claimedAt: new Date() },
  });
  if (res.count === 0) {
    return { ok: false, status: 409, message: "Task was already claimed" };
  }

  // BOT-RUN GATE (kept OFF by default): a claim MAY optionally kick off the
  // automated browser-bot assist (lib/queue.ts `warmupQueue`), but ONLY behind
  // `warmupBotEnabledForOrg(brandId)` from lib/warmup/entitlement.ts — the
  // single gate that requires ALL of: an ACTIVE paid warmup entitlement, the
  // leader's explicit opt-in (`botRunEnabled`), AND the global
  // WARMUP_FEATURE_ENABLED kill-switch. That kill-switch is the shelved bot's
  // hard OFF, so no global auto-run is enabled here. Left un-enqueued in the
  // human MVP; when the bot is un-shelved, this is the ONE place to enqueue and
  // the gate above is the ONLY predicate that may unlock it.

  return { ok: true };
}

/**
 * CLAIMED → DONE. Stamps completedAt and (optionally) the VA's notes. The task
 * must be in scope, claimed by THIS VA, and currently CLAIMED.
 */
export async function completeWarmupTask(
  taskId: string,
  vaUserId: string,
  creatorIds: readonly string[],
  notes: string | null,
): Promise<WarmupActionResult> {
  const task = await loadScopedTask(taskId, creatorIds);
  if (!task) return { ok: false, status: 404, message: "Task not found" };
  if (task.status !== "CLAIMED") {
    return { ok: false, status: 409, message: "Task must be claimed first" };
  }

  const res = await prisma.warmupTask.updateMany({
    where: {
      id: taskId,
      creatorUserId: { in: [...creatorIds] },
      vaUserId, // only the VA who claimed it can complete it
      status: "CLAIMED",
    },
    data: { status: "DONE", completedAt: new Date(), notes },
  });
  if (res.count === 0) {
    return {
      ok: false,
      status: 409,
      message: "Task is not yours to complete or was already completed",
    };
  }

  return { ok: true };
}
