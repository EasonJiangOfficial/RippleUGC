/**
 * Recovery for SCHEDULED posts whose BullMQ publish job is missing, mistimed,
 * or stale — the safety net the publish pipeline previously lacked.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Publication is driven ENTIRELY by a per-post BullMQ delayed job: scheduling
 * a post calls `postQueue.add("publish-post", …, { delay, jobId })` and stores
 * that `jobId` on `ScheduledPost.publishJobId`. The worker never scans for due
 * posts on its own — it only runs when BullMQ delivers a job. That makes the
 * DB row and the queued job two separate facts that can drift apart:
 *
 *   - A DB-only re-slot (`updateMany` on `scheduledAt`, e.g. the post-#338
 *     repair of Jordan's Drive rows) changes the row's time but leaves the old
 *     delayed job pointing at the OLD time — or no job at all. The row sits
 *     SCHEDULED forever (or fires at the wrong time). This is exactly the
 *     "scheduled but won't post" report.
 *   - A Redis hiccup during the original enqueue can leave a `publishJobId`
 *     that references a job that was never actually created.
 *   - Redis eviction / a lost delayed set / a worker that was down across the
 *     fire time can drop the job.
 *
 * In every case the row stays SCHEDULED with no live job and never publishes.
 *
 * THE FIX
 * ───────
 * `recoverOverdueScheduledPosts` periodically finds SCHEDULED posts whose
 * `scheduledAt` is already past (beyond a short grace window) and re-enqueues a
 * fresh publish job via {@link reEnqueueScheduledPublish}. The same helper
 * backs the worker's "fired too early" guard, so the worker becomes the single
 * authority on WHEN a post publishes regardless of queue/DB time drift.
 *
 * DOUBLE-POST SAFETY (critical)
 * ─────────────────────────────
 * Re-enqueue is a compare-and-swap on `publishJobId`: we only claim a row whose
 * `publishJobId` STILL equals the value we observed, swapping it to a fresh id.
 * The worker's publish claim is itself gated on `publishJobId` (worker/index.ts
 * `updateMany … where: { publishJobId: post.publishJobId, status: … }`), so the
 * moment we swap the id, ANY older/in-flight job's claim returns `count === 0`
 * and aborts. Only the job whose id matches the current `publishJobId` can ever
 * publish — re-enqueuing can therefore never cause a duplicate post.
 */
import { prisma } from "@/lib/prisma";
import {
  postQueue,
  enqueuePostReminder,
  type PublishJobData,
} from "@/lib/queue";

/**
 * How far past `scheduledAt` a post must be before the sweep treats it as
 * overdue. Keeps the sweep from racing a normal delayed job that is about to
 * fire on its own (BullMQ fires at-or-after the delay, never early).
 */
export const OVERDUE_GRACE_MS = 2 * 60 * 1000;

/**
 * A publish job that fires more than this far BEFORE `scheduledAt` is treated
 * as mistimed (a stale job from a re-slot, or clock skew) and re-enqueued for
 * the correct time instead of publishing early. Generous enough that normal
 * BullMQ jitter never trips it.
 */
export const EARLY_REENQUEUE_BUFFER_MS = 60 * 1000;

/**
 * Don't auto-resurrect posts that are overdue by more than this — content that
 * stale is better surfaced for a human decision than silently published days
 * or weeks late. Overridable via SCHEDULED_RECOVERY_MAX_OVERDUE_DAYS.
 */
export const MAX_OVERDUE_MS = ((): number => {
  const days = Number(process.env.SCHEDULED_RECOVERY_MAX_OVERDUE_DAYS);
  return Number.isFinite(days) && days > 0
    ? days * 24 * 60 * 60 * 1000
    : 7 * 24 * 60 * 60 * 1000;
})();

/** Max rows one sweep tick processes (keeps a backlog from monopolizing a tick). */
const SWEEP_BATCH = 100;

export interface RecoverResult {
  /** Overdue rows examined this tick (after the grace cutoff, before the cap). */
  scanned: number;
  /** Rows this tick claimed + re-enqueued. */
  reEnqueued: number;
  /**
   * SCHEDULED rows overdue beyond MAX_OVERDUE_MS — surfaced for manual review,
   * never auto-published. Counted by a separate capped read (≤ 50; a value of
   * 50 means "at least 50"), so they can't starve the recovery cap.
   */
  skippedAncient: number;
  /**
   * Overdue SCHEDULED rows in-window with no video or no targets — abandoned
   * /partial-create shells the worker can never publish. Counted and surfaced,
   * never re-enqueued (re-enqueuing loops on a guaranteed precondition failure).
   */
  skippedUnpublishable: number;
  /** Ids re-enqueued (for logging / alerting). */
  recoveredIds: string[];
}

/**
 * Compare-and-swap re-enqueue of a SCHEDULED post's publish job.
 *
 * Claims the row only if it is STILL `SCHEDULED` with the exact `publishJobId`
 * we observed, swapping in a fresh job id, then enqueues a `publish-post` job
 * to fire at `scheduledAt` (delay clamps to 0 when already past). Returns true
 * iff THIS call won the claim — a lost CAS (another tick/worker already moved
 * the row) returns false and enqueues nothing.
 *
 * `newJobId` is keyed on the post id + `now`, so a given post is re-enqueued at
 * most once per tick; a later tick (the worker still hasn't drained it) mints a
 * newer id, and the previous recovery job becomes a stale no-op via the
 * worker's publishJobId guard.
 */
export async function reEnqueueScheduledPublish(opts: {
  postId: string;
  expectedPublishJobId: string | null;
  scheduledAt: Date;
  now: number;
  reason: string;
}): Promise<boolean> {
  const { postId, expectedPublishJobId, scheduledAt, now, reason } = opts;
  const newJobId = `post-${postId}-recover-${now}`;

  // CAS: only claim a row still SCHEDULED with the publishJobId we saw. This is
  // what makes a duplicate post impossible — see the module docblock.
  const claim = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      status: "SCHEDULED",
      publishJobId: expectedPublishJobId,
    },
    data: { publishJobId: newJobId },
  });
  if (claim.count === 0) return false;

  const delayMs = Math.max(0, scheduledAt.getTime() - now);
  await postQueue.add(
    "publish-post",
    { scheduledPostId: postId } satisfies PublishJobData,
    { delay: delayMs, jobId: newJobId },
  );
  // Re-arm the warm-up reminder (no-op when already inside the lead window,
  // i.e. for an overdue post firing now).
  await enqueuePostReminder(postId, scheduledAt, now).catch(() => {});

  await prisma.postLog
    .create({
      data: {
        scheduledPostId: postId,
        level: "WARN",
        message:
          `Re-enqueued publish job (${reason}). ` +
          (delayMs === 0
            ? "Publishing now."
            : `Will publish in ${Math.round(delayMs / 1000)}s.`),
      },
    })
    .catch(() => {});

  return true;
}

/**
 * Find SCHEDULED posts whose time has passed (beyond the grace window) and
 * re-enqueue a publish job for each. Idempotent and safe to run on every
 * worker tick + at boot. Held posts are PENDING_APPROVAL (a different status)
 * and are never touched.
 */
export async function recoverOverdueScheduledPosts(
  now: number = Date.now(),
): Promise<RecoverResult> {
  const cutoff = new Date(now - OVERDUE_GRACE_MS);
  const floor = new Date(now - MAX_OVERDUE_MS);

  // Window the query to [floor, cutoff]: overdue but not ancient. The floor is
  // in the WHERE (not an in-loop filter) so a backlog of ancient rows can NEVER
  // occupy the SWEEP_BATCH cap and starve newer recoverable posts — every tick
  // sees the freshest 100 recoverable rows, oldest-first.
  //
  // PUBLISHABILITY: only re-enqueue posts the worker can actually publish — a
  // non-null video AND at least one target. Re-enqueuing a videoless/targetless
  // SCHEDULED shell (an abandoned/partial-create row) is pointless: the worker
  // throws its `videoId` / `targets.length > 0` preconditions, the job fails,
  // the row stays SCHEDULED, and the next tick re-enqueues it forever — a tight
  // loop that also spams publish-failure alerts. These shells were silently
  // stuck before this sweep existed; we leave them as-is (surfaced via the
  // count below), not in an endless retry. A real post always has a video +
  // targets from its create transaction, so this never skips a genuine row.
  const publishableWhere = {
    status: "SCHEDULED" as const,
    scheduledAt: { lte: cutoff, gte: floor },
    videoId: { not: null },
    targets: { some: {} },
  };
  const overdue = await prisma.scheduledPost.findMany({
    where: publishableWhere,
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_BATCH,
    select: { id: true, publishJobId: true, scheduledAt: true },
  });

  let reEnqueued = 0;
  const recoveredIds: string[] = [];

  for (const post of overdue) {
    const won = await reEnqueueScheduledPublish({
      postId: post.id,
      expectedPublishJobId: post.publishJobId,
      scheduledAt: post.scheduledAt,
      now,
      reason: "overdue recovery sweep",
    });
    if (won) {
      reEnqueued += 1;
      recoveredIds.push(post.id);
    }
  }

  if (reEnqueued > 0) {
    console.log(
      `[scheduled-recovery] re-enqueued ${reEnqueued} overdue SCHEDULED post(s): ${recoveredIds.join(", ")}`,
    );
  }

  // Surface (never auto-publish) posts overdue beyond the cap — content that
  // stale needs a human decision, not a silent late post. A separate, capped
  // read keeps their ids queryable in the logs without spamming per row.
  const ancient = await prisma.scheduledPost.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lt: floor } },
    orderBy: { scheduledAt: "asc" },
    take: 50,
    select: { id: true },
  });
  if (ancient.length > 0) {
    console.warn(
      `[scheduled-recovery] ${ancient.length}${ancient.length === 50 ? "+" : ""} SCHEDULED post(s) overdue by more than ` +
        `${Math.round(MAX_OVERDUE_MS / (24 * 60 * 60 * 1000))}d — NOT auto-published (stale; needs manual review): ` +
        ancient.map((a) => a.id).join(", "),
    );
  }

  // Surface overdue SCHEDULED shells the worker can never publish (no video or
  // no targets — abandoned/partial creates). We deliberately do NOT re-enqueue
  // them (that just loops on a guaranteed precondition failure); count them so
  // they're visible without spamming.
  const unpublishable = await prisma.scheduledPost.count({
    where: {
      status: "SCHEDULED",
      scheduledAt: { lte: cutoff, gte: floor },
      OR: [{ videoId: null }, { targets: { none: {} } }],
    },
  });
  if (unpublishable > 0) {
    console.warn(
      `[scheduled-recovery] ${unpublishable} overdue SCHEDULED post(s) have no video/targets — not publishable, skipped (likely abandoned drafts)`,
    );
  }

  return {
    scanned: overdue.length,
    reEnqueued,
    skippedAncient: ancient.length,
    skippedUnpublishable: unpublishable,
    recoveredIds,
  };
}
