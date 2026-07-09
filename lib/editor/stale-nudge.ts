/**
 * lib/editor/stale-nudge.ts — the Ultra editor-pool stale sweep (Inc 6b,
 * ultra-workflow-v2.md §1 / §5.x). Two independent, GLOBAL checks (system
 * sweep, not user-scoped), matching the MISSED-warmup sweep style:
 *
 *   1. CLAIMED > ~6h unfinished  → REMINDER notification to the claiming editor.
 *      A `lastNudgedAt` cooldown (default 6h) stops re-nudging every tick — the
 *      atomic guard folds it into the same `updateMany` so two concurrent ticks
 *      can't double-notify a task.
 *   2. AVAILABLE > ~2h unclaimed → ADMIN alert (recordAlert), so a pool nobody
 *      is draining is visible. recordAlert dedups by (source, code) itself.
 *
 * Rides `@@index([status, claimedAt])` / `@@index([status])` on EditTask.
 * lib-only: imported by the worker cron. Never imports Next.js code.
 */
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const CLAIMED_STALE_MS = 6 * 60 * 60 * 1000;
const NUDGE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const UNCLAIMED_STALE_MS = 2 * 60 * 60 * 1000;

/** Cap per sweep so a large backlog can't build an unbounded notify batch. */
const MAX_SWEEP = 200;

export interface StaleSweepSummary {
  readonly nudged: number;
  readonly unclaimedStale: number;
}

/**
 * Nudge claimed-but-unfinished tasks + alert on long-unclaimed tasks.
 *
 * @param now the sweep instant (injectable for tests); default `new Date()`.
 */
export async function sweepStalePoolTasks(
  now: Date = new Date(),
): Promise<StaleSweepSummary> {
  const nudged = await nudgeStaleClaimed(now);
  const unclaimedStale = await alertStaleUnclaimed(now);
  return { nudged, unclaimedStale };
}

/**
 * Find CLAIMED tasks older than the stale threshold whose last nudge is outside
 * the cooldown, notify the editor, and stamp `lastNudgedAt` via a per-task
 * atomic guard (so a concurrent tick that already nudged this task writes 0).
 */
async function nudgeStaleClaimed(now: Date): Promise<number> {
  const claimedBefore = new Date(now.getTime() - CLAIMED_STALE_MS);
  const cooldownBefore = new Date(now.getTime() - NUDGE_COOLDOWN_MS);

  const stale = await prisma.editTask.findMany({
    where: {
      status: "CLAIMED",
      editorUserId: { not: null },
      claimedAt: { lt: claimedBefore },
      OR: [{ lastNudgedAt: null }, { lastNudgedAt: { lt: cooldownBefore } }],
    },
    orderBy: { claimedAt: "asc" },
    take: MAX_SWEEP,
    select: {
      id: true,
      editorUserId: true,
      brandId: true,
      scheduledPost: { select: { description: true, script: true } },
    },
  });

  let nudged = 0;
  for (const task of stale) {
    if (!task.editorUserId) continue;

    // Recovery backstop (DE1/DE2): never nudge a DEPARTED editor. If the claimant
    // no longer holds an active EDITOR/HEAD_EDITOR seat in the task's org, reopen
    // the task AVAILABLE (detach the departed editor, keep the revision note) so
    // the work re-enters the pool instead of pinging someone who has left. A null
    // brandId can't be verified (DE4 blocks minting those) — nudge as before.
    if (task.brandId) {
      const stillMember = await prisma.brandTeamMember.findFirst({
        where: {
          brandId: task.brandId,
          userId: task.editorUserId,
          role: { in: ["EDITOR", "HEAD_EDITOR"] },
        },
        select: { id: true },
      });
      if (!stillMember) {
        await prisma.editTask.updateMany({
          where: {
            id: task.id,
            status: "CLAIMED",
            editorUserId: task.editorUserId,
          },
          data: {
            status: "AVAILABLE",
            editorUserId: null,
            claimedAt: null,
            lastNudgedAt: null,
          },
        });
        continue;
      }
    }

    // Atomic cooldown guard: only one tick wins the stamp for this task.
    const claim = await prisma.editTask.updateMany({
      where: {
        id: task.id,
        status: "CLAIMED",
        OR: [{ lastNudgedAt: null }, { lastNudgedAt: { lt: cooldownBefore } }],
      },
      data: { lastNudgedAt: now },
    });
    if (claim.count === 0) continue;

    nudged += 1;
    const label = (task.scheduledPost.description || task.scheduledPost.script || "").trim();
    const body = label
      ? `You claimed "${label.slice(0, 120)}" over 6 hours ago — finish and upload it to Drive READY when you can.`
      : "You claimed an edit over 6 hours ago — finish and upload it to Drive READY when you can.";
    await createNotification({
      userId: task.editorUserId,
      type: "EDITOR_POOL_TASK_STALE",
      title: "Edit still in progress",
      body,
      linkUrl: "/editor/queue",
      // Cooldown already enforced by lastNudgedAt; day-key keeps the inbox tidy.
      dedupeKey: `editor-pool-stale:${task.id}:${dayKey(now)}`,
    }).catch(() => {});
  }
  return nudged;
}

/**
 * Count AVAILABLE tasks older than the unclaimed threshold and, when any exist,
 * raise ONE admin alert (recordAlert dedups by source+code). Returns the count.
 */
async function alertStaleUnclaimed(now: Date): Promise<number> {
  const before = new Date(now.getTime() - UNCLAIMED_STALE_MS);
  const count = await prisma.editTask.count({
    where: { status: "AVAILABLE", createdAt: { lt: before } },
  });
  if (count > 0) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_EDITOR_POOL_STALE_SWEEP,
      code: ALERT_CODES.EDITOR_POOL_TASK_UNCLAIMED,
      message: `${count} Ultra edit task(s) have been unclaimed for over 2 hours.`,
      context: { unclaimedCount: count },
    }).catch(() => {});
  }
  return count;
}

function dayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}
