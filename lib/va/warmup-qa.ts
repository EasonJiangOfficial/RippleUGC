/**
 * Leader-facing warmup QA — list + review transitions (VA product, #172).
 *
 * The daily warmup lifecycle is PENDING → CLAIMED → DONE (worked by a VA), then
 * a leader/manager QAs the finished work: DONE → QA_PASSED | QA_FAILED. This
 * module is the leader side of that flow, distinct from lib/va/warmup-actions.ts
 * (the VA's claim/complete).
 *
 * SECURITY — ORG-SCOPED (IDOR guard): every read and write is filtered to
 * WarmupTasks whose CREATOR is a member (BrandMembership) of the acting leader's
 * org (`orgId`). A leader can only ever QA warmup done for a creator inside
 * their own org — never another org's tasks. The org id is resolved
 * server-side from the session (requireOrgLeader), never supplied by the client.
 *
 * MONEY-FREE by construction: only warmup account + task fields are read/written
 * — never earnings/pay/payout. QA shows session activity, never money.
 */
import { prisma } from "@/lib/prisma";

/** How many days back the leader QA list reaches by default. */
export const WARMUP_QA_LOOKBACK_DAYS = 7;

export type WarmupReviewVerdict = "QA_PASSED" | "QA_FAILED";

export interface WarmupQaTaskDto {
  id: string;
  status: string;
  day: number;
  claimedAt: Date | null;
  completedAt: Date | null;
  notes: string | null;
  va: { id: string; name: string | null; email: string };
  creator: { id: string; name: string | null; email: string };
  account: { id: string; platform: string; username: string | null };
}

/**
 * List recent warmup tasks awaiting or past QA for the leader's org. Includes
 * DONE (needs review) plus already-reviewed QA_PASSED/QA_FAILED (audit), for
 * the last `days` UTC days. Org-scoped: only creators who are members of
 * `orgId`.
 */
export async function listWarmupQaTasks(
  orgId: string,
  opts: { days?: number; now?: Date } = {},
): Promise<WarmupQaTaskDto[]> {
  const days = opts.days ?? WARMUP_QA_LOOKBACK_DAYS;
  const nowMs = (opts.now ?? new Date()).getTime();
  const sinceDay = Math.floor(nowMs / 86_400_000) - Math.max(0, days - 1);

  const tasks = await prisma.warmupTask.findMany({
    where: {
      day: { gte: sinceDay },
      status: { in: ["DONE", "QA_PASSED", "QA_FAILED"] },
      // ORG SCOPE: creator must be a member of THIS org.
      creator: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: {
      id: true,
      status: true,
      day: true,
      claimedAt: true,
      completedAt: true,
      notes: true,
      va: { select: { id: true, name: true, email: true } },
      creator: { select: { id: true, name: true, email: true } },
      connectedAccount: {
        select: { id: true, platform: true, username: true },
      },
    },
    orderBy: [{ day: "desc" }, { completedAt: "desc" }],
    take: 500,
  });

  return tasks.map((t) => ({
    id: t.id,
    status: t.status,
    day: t.day,
    claimedAt: t.claimedAt,
    completedAt: t.completedAt,
    notes: t.notes,
    va: { id: t.va.id, name: t.va.name, email: t.va.email },
    creator: {
      id: t.creator.id,
      name: t.creator.name,
      email: t.creator.email,
    },
    account: {
      id: t.connectedAccount.id,
      platform: t.connectedAccount.platform,
      username: t.connectedAccount.username,
    },
  }));
}

export type WarmupReviewResult =
  | { ok: true }
  | { ok: false; status: 404 | 409; message: string };

/**
 * Review a warmup task: DONE → QA_PASSED | QA_FAILED (or flip between the two
 * QA verdicts to correct a mistake). ORG-SCOPED + atomic:
 *
 *   - The task's creator must be a member of `orgId` (IDOR guard, enforced in
 *     the updateMany WHERE via the creator→membership subquery).
 *   - The status must currently be DONE / QA_PASSED / QA_FAILED — a PENDING or
 *     still-CLAIMED task can't be QA'd (a VA hasn't finished it). The set guard
 *     inside the write makes a lost-update race match 0 rows and 409.
 *
 * MONEY-FREE: writes only `status`. Never reads or writes any money field.
 */
export async function reviewWarmupTask(
  taskId: string,
  orgId: string,
  verdict: WarmupReviewVerdict,
): Promise<WarmupReviewResult> {
  const task = await prisma.warmupTask.findFirst({
    where: {
      id: taskId,
      creator: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: { id: true, status: true },
  });
  if (!task) return { ok: false, status: 404, message: "Task not found" };
  if (!["DONE", "QA_PASSED", "QA_FAILED"].includes(task.status)) {
    return {
      ok: false,
      status: 409,
      message: "Task must be completed by a VA before it can be reviewed",
    };
  }

  const res = await prisma.warmupTask.updateMany({
    where: {
      id: taskId,
      creator: { creatorMemberships: { some: { brandId: orgId } } },
      status: { in: ["DONE", "QA_PASSED", "QA_FAILED"] },
    },
    data: { status: verdict },
  });
  if (res.count === 0) {
    return {
      ok: false,
      status: 409,
      message: "Task is no longer reviewable",
    };
  }
  return { ok: true };
}
