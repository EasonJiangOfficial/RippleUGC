/**
 * worker/editor-job-notify.ts — ONE EMAIL PER NEW JOB, PER IN-SCOPE EDITOR.
 *
 * Owner, 2026-08-14, verbatim: *"they should get an email for every job and
 * they can choose to disable that in their settings"* / *"make it opt out"*.
 *
 * REPLACES worker/editor-job-digest.ts (the batched "N new jobs" email, at
 * most once per 4h window). The owner's later, explicit instruction overrides
 * that earlier batching decision: every job now gets its own email, subject to
 * the SAME `EditorProfile.emailOnNewJobs` opt-out (still defaulting TRUE — see
 * that column's docblock in prisma/schema.prisma).
 *
 * ═══ WHY THIS STILL RUNS IN A WORKER, NOT THE CREATOR'S SUBMIT PATH ════════
 * `notifyEditorsRequestAvailable` (lib/editor/notifications.ts) writes the
 * IN-APP fan-out inline, under a recipient cap / concurrency cap / wall-clock
 * deadline, because that path is on the critical path of a PAID creator
 * request. Doing a `User.findUnique` + `EmailOutbox` insert per editor on that
 * same path is precisely the failure its `skipEmail: true` protects against —
 * see that module's docblock. That constraint did not change just because the
 * email is no longer batched, so this stays a periodic worker tick: near
 * real-time (every 5 minutes, matching this file's sibling housekeeping
 * crons — editor-pool-mint, edit-request-timeout-sweep — in worker/index.ts),
 * but off the paid request's critical path.
 *
 * ═══ NO TIME WINDOW. RESCAN + MESSAGE-KEY DEDUPE INSTEAD ═══════════════════
 * The old digest computed a CLOSED, ALIGNED time bucket per tick so a request
 * could never be double-counted or skipped. That machinery bought correctness
 * for a BATCHED count, but for a per-(job, editor) SEND it is worse than the
 * simpler alternative: every tick rescans every currently-AVAILABLE job (not
 * just ones created since the last tick) and attempts a send for every
 * in-scope editor. `sendEditorJobAvailableEmail`'s outbox `messageKey` —
 * `editor-job-available:<requestId>:<editorUserId>` — makes an already-sent
 * pair a cheap no-op (`enqueueEmail` dedupes on a REAL DB unique constraint),
 * so re-attempting it costs one `findUnique` and nothing else.
 *
 * This buys a property the windowed design did NOT have: a job is never
 * silently skipped forever. If a tick is late, capped, or the worker is down
 * for an hour, the NEXT tick just tries again — nothing needs to remember
 * "where it got to". The trade is doing that redundant dedupe check on every
 * still-open job on every tick, which is the ceiling named below.
 *
 * ponytail: this is O(open jobs × editors in scope) PER TICK, including jobs
 * already fully notified — cheap at today's scale (a handful of editors, a
 * pool that clears in hours), but if the AVAILABLE pool or editor count grows
 * a lot, the fix is a cursor (skip jobs whose outbox rows already cover every
 * in-scope editor) rather than a full rescan every 5 minutes.
 *
 * ═══ BOUNDS ═════════════════════════════════════════════════════════════
 *   · JOB_NOTIFY_JOB_CAP — at most this many AVAILABLE jobs are scanned per
 *     tick, oldest first. Overflow is NOT lost: those jobs are still
 *     AVAILABLE, so the next tick (5 minutes later) picks them up.
 *   · Editors-per-job is bounded by `editorsInScopeForRequest`'s own read
 *     limit (lib/editor/scope.ts) — the SAME bound the paid-request fan-out
 *     uses, not a second literal that could drift from it.
 *   · FAIL-SOFT PER (job, editor): one poisoned pair is counted and skipped;
 *     the run continues. One poisoned SCOPE READ (per job) is likewise
 *     counted and skipped rather than aborting the whole tick.
 *
 * NO PROVIDER CALL HAPPENS HERE. This inserts outbox rows via
 * `sendEditorJobAvailableEmail`; `worker/email-outbox.ts` is the only thing
 * that talks to Resend/SES.
 */
import { prisma } from "@/lib/prisma";
import { sendEditorJobAvailableEmail } from "@/lib/editor/request-emails";
import { editorsInScopeForRequest } from "@/lib/editor/scope";
import { EDITOR_MARKETPLACE_PATH } from "@/lib/editor/notifications";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

/** Bounds how many AVAILABLE jobs one tick scans. Oldest first, so a large
 *  overflow still drains in FIFO order across ticks rather than starving the
 *  oldest jobs behind newer ones. */
export const JOB_NOTIFY_JOB_CAP = 200;

export interface EditorJobNotifySummary {
  /** AVAILABLE jobs considered this tick, after the cap. */
  readonly jobsScanned: number;
  /** Jobs beyond the cap, deferred to the next tick (still AVAILABLE, not lost). */
  readonly jobsOverflow: number;
  /** Every (job, in-scope editor) pair a send was attempted for. */
  readonly recipientsAttempted: number;
  /** A NEW outbox row was created. */
  readonly emailed: number;
  /** This exact (job, editor) pair already had an outbox row — absorbed. */
  readonly deduped: number;
  /** `EditorProfile.emailOnNewJobs === false`. */
  readonly skippedOptedOut: number;
  /** No address, or a bounced/complained one. */
  readonly skippedUnmailable: number;
  /** A scope read or a send threw, or returned NOT_FOUND/ERROR. */
  readonly errors: number;
}

/**
 * Run one tick. Safe to call concurrently with itself and safe to call after
 * a gap of any length — every AVAILABLE job is reconsidered every tick, and
 * the outbox messageKey is what makes a repeat attempt a no-op.
 */
export async function runEditorJobNotify(
  opts: { now?: Date; jobCap?: number } = {},
): Promise<EditorJobNotifySummary> {
  const now = opts.now ?? new Date();
  const cap = opts.jobCap ?? JOB_NOTIFY_JOB_CAP;

  const summary = {
    jobsScanned: 0,
    jobsOverflow: 0,
    recipientsAttempted: 0,
    emailed: 0,
    deduped: 0,
    skippedOptedOut: 0,
    skippedUnmailable: 0,
    errors: 0,
  };

  const jobs = await prisma.editRequest.findMany({
    where: { status: EDIT_REQUEST_STATUS.AVAILABLE },
    select: { id: true, brandId: true },
    // Oldest first — see JOB_NOTIFY_JOB_CAP's docblock on why FIFO matters
    // once a run is capped.
    orderBy: { createdAt: "asc" },
    take: cap + 1,
  });
  if (jobs.length > cap) summary.jobsOverflow = jobs.length - cap;
  const targets = jobs.slice(0, cap);
  summary.jobsScanned = targets.length;

  for (const job of targets) {
    let editorIds: string[];
    try {
      // SCOPE: exactly the population that can see/claim this job — the same
      // predicate the paid-request fan-out uses, not a second derivation.
      editorIds = await editorsInScopeForRequest(job.brandId);
    } catch (err) {
      summary.errors += 1;
      console.error(
        `[editor-job-notify] scope resolution failed for job ${job.id}:`,
        err,
      );
      continue;
    }

    for (const editorUserId of editorIds) {
      summary.recipientsAttempted += 1;
      try {
        const res = await sendEditorJobAvailableEmail({
          editRequestId: job.id,
          editorUserId,
          marketplacePath: EDITOR_MARKETPLACE_PATH,
          now,
        });
        if (res.sent) {
          if (res.deduped) summary.deduped += 1;
          else summary.emailed += 1;
        } else if (res.reason === "OPTED_OUT") {
          summary.skippedOptedOut += 1;
        } else if (res.reason === "NO_RECIPIENT") {
          summary.skippedUnmailable += 1;
        } else {
          // NOT_FOUND (the request vanished between scan and send) or ERROR.
          summary.errors += 1;
        }
      } catch (err) {
        // `sendEditorJobAvailableEmail` never throws by construction, but a
        // poisoned pair must never be able to stall the rest of the fan-out
        // even if that contract is ever violated.
        summary.errors += 1;
        console.error(
          `[editor-job-notify] job ${job.id} editor ${editorUserId} failed:`,
          err,
        );
      }
    }
  }

  return summary;
}
