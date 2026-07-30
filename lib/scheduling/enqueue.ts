/**
 * Shared scheduling layer — the "THIS POST WILL PUBLISH" chokepoint.
 *
 * Collapses the THREE hand-rolled, byte-identical enqueue sequences that
 * previously lived at:
 *   • `app/api/posts/route.ts`                  (creator create)
 *   • `app/api/videos/from-drive-batch/route.ts` (Drive batch import)
 *   • `worker/index.ts` (`dispatchDriveImportedPost`)  (Drive watch auto-post)
 *
 * Each was:
 *     const jobId = `post-${post.id}-${Date.now()}`;
 *     await prisma.scheduledPost.update({ where: { id }, data: { publishJobId: jobId } });
 *     const delayMs = Math.max(0, scheduledAt.getTime() - Date.now());
 *     await postQueue.add("publish-post", { scheduledPostId: id }, { delay: delayMs, jobId });
 *     await enqueuePostReminder(id, scheduledAt);
 *     await scheduleVaWarmupRemindersForUltraPost(id, scheduledAt, userId);
 *
 * See `./types.ts` for the worker-boundary and no-barrel rules.
 *
 * ── WHAT IS *NOT* MIGRATED ONTO THIS FUNCTION, AND WHY ────────────────────
 * There are eight `publishJobId` mint + `postQueue.add` sites in total. Only
 * the three above share this shape. The other five each differ in a
 * load-bearing way and were deliberately LEFT ALONE — folding them in would
 * be a behaviour change disguised as deduplication:
 *
 *   • `reEnqueueScheduledPublish` (`lib/posts/recover-scheduled.ts`) — uses a
 *     COMPARE-AND-SET `updateMany` (not a blind `update`) as its claim, mints
 *     a differently-shaped `post-<id>-recover-<now>` id, takes `now` as a
 *     parameter instead of calling `Date.now()`, SWALLOWS a reminder failure
 *     (`.catch(() => {})`), and writes a WARN `PostLog`. It is also the one
 *     helper that was already shared (3 callers).
 *   • `app/api/posts/[id]/route.ts` release-from-hold and reschedule — the
 *     mint happens INSIDE a `SELECT … FOR UPDATE` transaction, folded into
 *     the same write as the status flip, with an explicit rollback on enqueue
 *     failure.
 *   • `lib/messaging/index.ts` brand-approve — an atomic
 *     `PENDING_APPROVAL → SCHEDULED` claim that mints the job in the claim
 *     itself, with a rollback `updateMany` if the enqueue throws.
 *   • `lib/ultra/dispatch.ts` — mints inside the transaction, enqueues after
 *     commit, and deliberately does NOT unwind on enqueue failure.
 *
 * ── ORDERING AND FAILURE SEMANTICS ARE PRESERVED EXACTLY ──────────────────
 * `Date.now()` is still called TWICE, in the same order (once for the job id,
 * once for the delay). `enqueuePostReminder` is still awaited WITHOUT a
 * `.catch`, so a Redis blip still throws — at all three call sites that
 * rejection was, and still is, caught by the caller's own surrounding
 * `try`/`catch`, after the publish job has already been enqueued. The VA
 * warmup step still runs last, after the reminder.
 */
import { prisma } from "@/lib/prisma";
import { postQueue, enqueuePostReminder } from "@/lib/queue";
import type { PublishJobData } from "@/lib/queue";
import { resolvePublishDestination } from "./destination";
import type { ScheduleIntent } from "./types";

/** What was actually enqueued. Returned so callers/tests can assert on it. */
export interface EnqueuedPublishJob {
  postId: string;
  /** The versioned `publishJobId` now persisted on the row. */
  jobId: string;
  scheduledAt: Date;
  /** BullMQ delay actually used — clamped to 0 for an already-past time. */
  delayMs: number;
}

export interface EnqueueScheduledPublishArgs {
  postId: string;
  /**
   * The time the post should go live. For a VA-grid-managed row this is the
   * SNAPPED slot, not the raw client-requested time — the caller resolves that
   * before calling.
   */
  scheduledAt: Date;
  intent: ScheduleIntent;
  /**
   * Side effects that must run AFTER the publish job is enqueued but which
   * cannot live inside this module.
   *
   * ⚠️ This callback exists for a hard architectural reason, not for
   * convenience. The remaining shared step —
   * `scheduleVaWarmupRemindersForUltraPost` (`lib/va/warmup-reminder.ts`) —
   * transitively imports `@/lib/plan`, which imports BOTH `next/server` and
   * `next-auth`. Importing it here would drag Next.js into a module that
   * `worker/index.ts` depends on, extending exactly the boundary violation
   * this layer is supposed to contain. So the Next-coupled tail stays with
   * the caller and is injected.
   *
   * It is ALSO where the three sites genuinely differ, so injecting it
   * preserves those differences instead of silently normalising them:
   *   • `CREATOR_API` / `DRIVE_BATCH_IMPORT` pass the SESSION user id and,
   *     for a VA-grid-managed row, additionally mint `VaWarmupTask` rows via
   *     `mintWarmupTasks`.
   *   • `DRIVE_WATCH_WORKER` passes the POST's own `userId` (there is no
   *     session) and mints NO warmup tasks.
   *
   * A rejection propagates, matching the pre-refactor code where these calls
   * were awaited inline.
   */
  afterEnqueue?: (job: EnqueuedPublishJob) => Promise<void>;
}

/**
 * Mint a versioned `publishJobId`, persist it, and enqueue the delayed
 * `publish-post` job — the single switch that makes a post publishable.
 *
 * The `publishJobId` write must land BEFORE the queue add: the worker refuses
 * any job whose `job.id` does not match the row's stored `publishJobId`, so
 * the reverse order would let a zero-delay job lose the race and abort.
 */
export async function enqueueScheduledPublish(
  args: EnqueueScheduledPublishArgs,
): Promise<EnqueuedPublishJob> {
  const { postId, scheduledAt, intent, afterEnqueue } = args;

  // ⛳ Destination seam (see ./destination.ts). Today this is unconditionally
  // PUBLISH_QUEUE, so the switch below always takes the first branch and
  // behaviour is identical to the pre-refactor code. The switch is
  // exhaustive on purpose: adding `EXTERNAL_SHEET` to the union makes `tsc`
  // fail here until the Sheet delivery path is written, so a new destination
  // cannot silently fall through to auto-publishing.
  const destination = resolvePublishDestination(intent);
  if (destination !== "PUBLISH_QUEUE") {
    throw new Error(
      `[scheduling] publish destination "${destination}" is not implemented — ` +
        `resolvePublishDestination() must not return it yet (post ${postId}).`,
    );
  }

  // Versioned job id. This is what makes a stale delayed job harmless: the
  // worker compares `job.id` against the row's stored `publishJobId` and
  // aborts on a mismatch.
  const jobId = `post-${postId}-${Date.now()}`;
  await prisma.scheduledPost.update({
    where: { id: postId },
    data: { publishJobId: jobId },
  });

  const delayMs = Math.max(0, scheduledAt.getTime() - Date.now());
  await postQueue.add(
    "publish-post",
    { scheduledPostId: postId } satisfies PublishJobData,
    { delay: delayMs, jobId },
  );

  // Warm-up reminder ~5 min before go-live (no-ops if the post is sooner than
  // that). NOT wrapped in `.catch` — see the module docblock.
  await enqueuePostReminder(postId, scheduledAt);

  const job: EnqueuedPublishJob = { postId, jobId, scheduledAt, delayMs };
  if (afterEnqueue) await afterEnqueue(job);
  return job;
}
