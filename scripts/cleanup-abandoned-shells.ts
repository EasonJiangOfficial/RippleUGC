/**
 * Cleanup for genuinely abandoned SCHEDULED-post "shells" — the same rows
 * lib/posts/recover-scheduled.ts's cron sweep fires the WARN
 * SCHEDULED_SHELLS_ABANDONED alert for (status SCHEDULED, no video and/or no
 * targets, and NO sign of active production — no campaign, script,
 * reference video, Ultra provenance, editor work, and creativePhase still at
 * its NOT_STARTED default). That cron's alert bucket has NO
 * age floor by design (an abandoned shell is abandoned regardless of age —
 * see recover-scheduled.ts's `skippedAbandoned` docblock), but a script that
 * actually MUTATES rows should only ever touch ones old enough to be
 * unambiguous. This script therefore narrows the cron's own predicate with
 * an additional floor: only rows whose `scheduledAt` is at least
 * CLEANUP_MIN_AGE_MS in the past (default 7 days — mirrors
 * recover-scheduled.ts's MAX_OVERDUE_MS default) are ever touched.
 *
 * ACTION: sets `status` -> CANCELLED (non-destructive — the row and its
 * PostLog history are kept for audit; it simply stops being SCHEDULED, so it
 * drops out of the cron's abandoned bucket and stops triggering the alert)
 * plus an audit PostLog entry. Never deletes a row.
 *
 * DRY-RUN BY DEFAULT: prints every matched row and exits without changing
 * anything. Pass --execute to actually cancel them.
 *
 * IDEMPOTENT: a CANCELLED row never matches `status: "SCHEDULED"` again, so
 * re-running this script (with or without --execute) after a successful
 * --execute run finds nothing left to do for those rows. Each cancel is also
 * individually CAS-guarded on the FULL abandoned predicate re-evaluated at
 * write time (id + status SCHEDULED + still videoless + still no
 * production marker + still past the age floor) — not just `status`, so a
 * row that gained a video/targets or a production marker between the scan
 * and the write (e.g. a human filled it in, or Ultra dropped a script into
 * it, while it happened to still be SCHEDULED) loses the claim instead of
 * being wrongly cancelled.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-abandoned-shells.ts             # dry run (default)
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-abandoned-shells.ts --execute    # actually cancel
 *
 * Ships for the operator to run — NEVER run against a live DB by the unit
 * that authored it.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

/**
 * Minimum age (ms) a shell must have before this script will touch it.
 * Mirrors lib/posts/recover-scheduled.ts's MAX_OVERDUE_MS default (7 days)
 * but is independently overridable so an operator can widen/narrow the
 * cleanup's safety floor without touching the cron's own recovery threshold.
 */
export const CLEANUP_MIN_AGE_MS = ((): number => {
  const days = Number(process.env.SCHEDULED_SHELL_CLEANUP_MIN_AGE_DAYS);
  return Number.isFinite(days) && days > 0
    ? days * 24 * 60 * 60 * 1000
    : 7 * 24 * 60 * 60 * 1000;
})();

export interface AbandonedShellCandidate {
  id: string;
  userId: string;
  scheduledAt: Date;
  createdAt: Date;
}

/**
 * Exact mirror of lib/posts/recover-scheduled.ts's `skippedAbandoned` where
 * clause (status SCHEDULED, videoless, no
 * campaign/script/reference/Ultra or editor-work marker, creativePhase still NOT_STARTED),
 * narrowed to rows at least `minAgeMs` past their scheduledAt. Exported so a
 * test can assert this stays byte-for-byte aligned with the cron's own
 * predicate (minus the age floor, which the cron intentionally omits for its
 * alert but this cleanup intentionally adds for safety).
 *
 * `creativePhase: "NOT_STARTED"` (added 2026-07-26) matters MORE here than it
 * does in the cron: this predicate is the CAS guard on a write that flips rows
 * to CANCELLED. Without it, a creator's planner row sitting in FILMING or
 * FEEDBACK — 5 of the 7 rows the alert was firing on in production — was
 * eligible to be cancelled out from under them. See the
 * ACTIVE_PRODUCTION_MARKERS docblock in lib/posts/recover-scheduled.ts.
 */
export function buildAbandonedShellWhere(
  now: number,
  minAgeMs: number,
): Prisma.ScheduledPostWhereInput {
  const floor = new Date(now - minAgeMs);
  return {
    status: "SCHEDULED",
    scheduledAt: { lte: floor },
    videoId: null,
    campaignId: null,
    ultraScriptDroppedAt: null,
    script: null,
    referenceVideoId: null,
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    editedVideoId: null,
    editedByUserId: null,
    editStartedAt: null,
    editAssets: { none: {} },
    editDeliveries: { none: {} },
    revisionEvents: { none: {} },
    editBreaks: { none: {} },
    plannedEditRequests: { none: {} },
    batchEditRequestId: null,
    editTask: { is: null },
    editClaimDueAt: null,
    editDeliveryDueAt: null,
  };
}

export async function findAbandonedShells(
  now: number = Date.now(),
  minAgeMs: number = CLEANUP_MIN_AGE_MS,
): Promise<AbandonedShellCandidate[]> {
  return prisma.scheduledPost.findMany({
    where: buildAbandonedShellWhere(now, minAgeMs),
    orderBy: { scheduledAt: "asc" },
    select: { id: true, userId: true, scheduledAt: true, createdAt: true },
  });
}

/**
 * Cancel one abandoned shell. CAS-guarded on the FULL abandoned predicate
 * (id + status SCHEDULED + still videoless + still no production
 * marker + still past the age floor) re-evaluated AT WRITE TIME, not merely
 * `status` — a row that gained a video/targets or a production marker
 * between the scan and this call while remaining SCHEDULED (e.g. a human
 * filled it in) must lose the claim, not get cancelled anyway. Returns true
 * iff this call won the claim.
 */
export async function cancelAbandonedShell(
  row: AbandonedShellCandidate,
  now: number = Date.now(),
  minAgeMs: number = CLEANUP_MIN_AGE_MS,
): Promise<boolean> {
  const claim = await prisma.$transaction((tx) =>
    claimAbandonedShellInTransaction(tx, row.id, now, minAgeMs),
  );
  if (claim === 0) return false;

  await prisma.postLog
    .create({
      data: {
        scheduledPostId: row.id,
        level: "WARN",
        message:
          "Cancelled by scripts/cleanup-abandoned-shells.ts — abandoned shell " +
          "(no video, production marker, or editing work), " +
          `overdue since ${row.scheduledAt.toISOString()}.`,
      },
    })
    // Best-effort audit trail — never let a PostLog hiccup undo a cancel
    // that already committed.
    .catch(() => {});

  return true;
}

/** Same claim used by cleanup; exported so a real-DB race test can hold commit. */
export async function claimAbandonedShellInTransaction(
  tx: Prisma.TransactionClient,
  postId: string,
  now: number,
  minAgeMs: number,
): Promise<number> {
  // Presign takes this same row lock before inserting a child asset. Once we
  // hold it, a fresh READ COMMITTED update can see every prior child commit.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ScheduledPost" WHERE id = ${postId} FOR UPDATE
  `;
  if (locked.length === 0) return 0;
  const result = await tx.scheduledPost.updateMany({
    where: { id: postId, ...buildAbandonedShellWhere(now, minAgeMs) },
    data: { status: "CANCELLED" },
  });
  return result.count;
}

async function main(): Promise<void> {
  const execute = process.argv.includes("--execute");
  const now = Date.now();
  const minAgeDays = Math.round(CLEANUP_MIN_AGE_MS / (24 * 60 * 60 * 1000));

  const candidates = await findAbandonedShells(now);

  if (candidates.length === 0) {
    console.log("[cleanup-abandoned-shells] no abandoned shells found ✓");
    return;
  }

  console.log(
    `[cleanup-abandoned-shells] ${candidates.length} abandoned shell(s) ` +
      `(overdue >= ${minAgeDays}d, no video or production/editing marker)` +
      `${execute ? "" : " — DRY RUN, nothing will change"}:`,
  );
  for (const row of candidates) {
    console.log(
      `  - ${row.id}  user=${row.userId}  scheduledAt=${row.scheduledAt.toISOString()}` +
        `  createdAt=${row.createdAt.toISOString()}`,
    );
  }

  if (!execute) {
    console.log(
      "[cleanup-abandoned-shells] dry run — re-run with --execute to cancel these rows.",
    );
    return;
  }

  let cancelled = 0;
  for (const row of candidates) {
    if (await cancelAbandonedShell(row, now)) cancelled += 1;
  }
  console.log(
    `[cleanup-abandoned-shells] cancelled ${cancelled}/${candidates.length} row(s) ✓`,
  );
}

// Guarded so importing this module (e.g. from a test, to exercise the
// exported pure/DB helpers above) never triggers a live run — every other
// scripts/*.ts in this repo calls main() unconditionally, which is fine for
// a script that is only ever invoked directly via `tsx`, but this one is
// deliberately import-safe so its predicate logic is unit-testable without
// a real DATABASE_URL.
if (require.main === module) {
  main()
    .catch((err) => {
      console.error("[cleanup-abandoned-shells] FAILED:", err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
