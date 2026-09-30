/**
 * Auto-retry sweep: replay FAILED targets whose scheduled auto-retry is due.
 *
 * Serves EVERY auto-retry scheduler that writes `PostTarget.autoRetryAt`:
 *   - lib/posts/cap-retry.ts — TikTok's 24h active-creator cap (~24h out)
 *   - lib/posts/youtube-quota-defer.ts — YouTube's daily upload quota
 *     (once, just after the next midnight-Pacific reset)
 *   - lib/posts/transient-retry.ts — transient provider errors (5xx/network,
 *     e.g. a PFM gateway 502 on the publish create) with escalating
 *     ~10m/20m/40m spacing
 *
 * The sweep — run on a worker cron — finds targets now due and replays each
 * through the SAME {@link retryPublishTarget} engine the manual "Post again"
 * button uses. That engine does its own atomic FAILED→PUBLISHING claim, so a
 * replay can never double-post a target that already went live.
 *
 * Re-deferral is owned by `retryPublishTarget`'s failure branches (its cap
 * branch calls `scheduleCapRetryIfEligible`; its transient branch calls
 * `scheduleTransientRetryIfEligible` — which also fires the give-up
 * notification when the budget is spent), so this sweep does NOT reschedule
 * itself — it only claims due targets and tallies outcomes.
 *
 * DOUBLE-FIRE SAFETY: each target is claimed by atomically clearing its
 * `autoRetryAt` (due → null) before the replay. Two concurrent cron replicas
 * race on that single-row update; only the winner (count === 1) proceeds, so a
 * target is replayed by at most one tick.
 */
import { prisma } from "@/lib/prisma";
import { isPostingPaused } from "@/lib/posting/maintenance";
import {
  retryPublishTarget,
  type RetryPublishResult,
} from "@/lib/posts/retry-publish";
import { notifyCapRetryGaveUp } from "@/lib/notification-service";

/** Max targets one sweep tick replays (keeps a backlog from monopolizing a tick). */
const CAP_SWEEP_BATCH = 50;

export interface CapRetrySweepResult {
  /** Due targets this tick claimed + replayed. */
  attempted: number;
  /** Replays that published the target (cap cleared). */
  republished: number;
  /** Replays still blocked by the cap and re-deferred for a later tick. */
  stillCapped: number;
  /** Replays still capped but out of auto-retry budget — left FAILED. */
  gaveUp: number;
  /**
   * Replays that failed transiently again (provider still down) and were
   * re-deferred by retryPublishTarget's transient branch for a later tick.
   */
  redeferredTransient: number;
  /** Replays that failed for a non-retryable reason (disconnected acct, 4xx, exhausted budget, etc.) — left FAILED. */
  otherFailure: number;
  /** Target ids successfully republished (for logging). */
  republishedTargetIds: string[];
}

/**
 * Find cap-deferred targets now due and replay each. Idempotent and safe to run
 * on every worker tick. `now` is injectable for tests.
 */
export async function recoverCapDeferredTargets(
  now: number = Date.now(),
): Promise<CapRetrySweepResult> {
  // POSTING MAINTENANCE MODE: bail BEFORE the claim loop, which clears
  // `autoRetryAt` as its claim. Running while paused would consume every
  // due target's retry slot for a publish that cannot happen. Returning the
  // empty result leaves `autoRetryAt` set, so each target is simply picked up
  // by a later tick once posting is back on.
  if (isPostingPaused()) {
    return {
      attempted: 0,
      republished: 0,
      stillCapped: 0,
      gaveUp: 0,
      redeferredTransient: 0,
      otherFailure: 0,
      republishedTargetIds: [],
    };
  }

  const dueCutoff = new Date(now);
  const due = await prisma.postTarget.findMany({
    where: { status: "FAILED", autoRetryAt: { not: null, lte: dueCutoff } },
    orderBy: { autoRetryAt: "asc" },
    take: CAP_SWEEP_BATCH,
    select: { id: true, scheduledPostId: true },
  });

  const result: CapRetrySweepResult = {
    attempted: 0,
    republished: 0,
    stillCapped: 0,
    gaveUp: 0,
    redeferredTransient: 0,
    otherFailure: 0,
    republishedTargetIds: [],
  };

  for (const target of due) {
    // Claim: atomically clear autoRetryAt so a concurrent replica can't also
    // replay this target. Only the tick that flips due → null proceeds.
    const claim = await prisma.postTarget.updateMany({
      where: { id: target.id, status: "FAILED", autoRetryAt: { not: null, lte: dueCutoff } },
      data: { autoRetryAt: null },
    });
    if (claim.count === 0) continue;
    result.attempted += 1;

    let outcome: RetryPublishResult;
    try {
      outcome = await retryPublishTarget({
        postId: target.scheduledPostId,
        targetId: target.id,
      });
    } catch (err) {
      // A thrown error is treated like a non-cap failure: leave it FAILED (the
      // claim already cleared autoRetryAt) and surface it. No reschedule loop.
      console.error(
        `[cap-retry] replay threw for target ${target.id}:`,
        err instanceof Error ? err.message : err,
      );
      result.otherFailure += 1;
      continue;
    }

    if (outcome.ok) {
      result.republished += 1;
      result.republishedTargetIds.push(target.id);
      continue;
    }

    if (outcome.code === "TIKTOK_RATE_CAP") {
      // Still capped. retryPublishTarget's cap branch already re-deferred (or
      // gave up if the budget is spent) via scheduleCapRetryIfEligible — so we
      // re-read to tally which happened, without scheduling anything here.
      const refreshed = await prisma.postTarget.findUnique({
        where: { id: target.id },
        select: { autoRetryAt: true },
      });
      if (refreshed?.autoRetryAt) {
        result.stillCapped += 1;
      } else {
        // Budget spent — the target stays FAILED for good. The creator was told
        // of the INITIAL failure, not this give-up, so notify them once that the
        // auto-retry exhausted and TikTok is still over its limit. Best-effort.
        result.gaveUp += 1;
        try {
          const post = await prisma.scheduledPost.findUnique({
            where: { id: target.scheduledPostId },
            select: { userId: true },
          });
          if (post?.userId) {
            await notifyCapRetryGaveUp({
              userId: post.userId,
              postId: target.scheduledPostId,
            });
          }
        } catch (err) {
          console.error(
            `[cap-retry] give-up notify failed for target ${target.id}:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      continue;
    }

    // Non-cap failure. If retryPublishTarget's TRANSIENT branch re-deferred
    // the target (provider still down → autoRetryAt set again), tally it as a
    // re-deferral, not a terminal failure. Anything else (disconnected
    // account, deleted campaign, validation, exhausted budget) is left FAILED
    // for manual action — the give-up notification is owned by
    // retryPublishTarget's transient branch, not the sweep.
    const refreshedTransient = await prisma.postTarget.findUnique({
      where: { id: target.id },
      select: { autoRetryAt: true },
    });
    if (refreshedTransient?.autoRetryAt) {
      result.redeferredTransient += 1;
    } else {
      result.otherFailure += 1;
    }
  }

  if (result.attempted > 0) {
    console.log(
      `[cap-retry] swept ${result.attempted} due target(s): ` +
        `${result.republished} republished, ${result.stillCapped} still capped (re-deferred), ` +
        `${result.redeferredTransient} transient re-deferred, ` +
        `${result.gaveUp} gave up, ${result.otherFailure} other failure` +
        (result.republishedTargetIds.length
          ? ` | published: ${result.republishedTargetIds.join(", ")}`
          : ""),
    );
  }

  return result;
}
