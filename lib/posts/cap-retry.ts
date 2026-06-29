/**
 * Scheduling policy for auto-retrying a TikTok target that failed with the 24h
 * active-creator cap (`reached_active_user_cap`).
 *
 * WHY
 * ───
 * TikTok's cap is a TRANSIENT platform limit on Post for Me's TikTok client:
 * once it's hit, every publish to TikTok fails until the rolling 24h window
 * resets. Retrying before then can't succeed. Rather than strand the target as
 * FAILED and make the creator come back tomorrow and click retry, we schedule
 * an automatic re-publish for after the window resets.
 *
 * HOW
 * ───
 * Two new `PostTarget` columns drive it:
 *   - `autoRetryAt`    — earliest time the cap-recovery cron may re-attempt this
 *                        target (null = nothing scheduled).
 *   - `autoRetryCount` — how many automatic retries have been SCHEDULED, so a
 *                        persistently-capped target can't auto-retry forever.
 *
 * {@link scheduleCapRetryIfEligible} is called wherever a cap failure is
 * observed (the worker's initial publish loop, and `retryPublishTarget`'s cap
 * branch — which covers the manual "Post again" button, the email retry link,
 * AND the cron's own re-attempts). The cron ({@link recoverCapDeferredTargets}
 * in cap-retry-sweep.ts) picks up due targets and replays them through the same
 * `retryPublishTarget` engine the manual button uses.
 *
 * This module intentionally imports ONLY prisma (no `retry-publish`) so that
 * `retry-publish` can import it without a cycle.
 */
import { prisma } from "@/lib/prisma";

/**
 * Max number of AUTOMATIC retries for a single capped target. After this many
 * scheduled attempts the target is left FAILED for a manual retry — if the cap
 * hasn't cleared in ~5 days (5 × ~24.5h), something beyond the normal rolling
 * 24h window is wrong and a human should look. The creator is notified on this
 * final give-up (see recoverCapDeferredTargets' gaveUp branch). Overridable via
 * `TIKTOK_CAP_MAX_AUTO_RETRIES`.
 */
export const MAX_CAP_AUTO_RETRIES = ((): number => {
  const n = Number(process.env.TIKTOK_CAP_MAX_AUTO_RETRIES);
  return Number.isInteger(n) && n >= 0 ? n : 5;
})();

/**
 * How long after a cap failure to wait before the next automatic attempt.
 * TikTok's cap resets 24h after it was hit; add a buffer so we attempt just
 * AFTER the window rather than racing its edge. Overridable via
 * `TIKTOK_CAP_RETRY_DELAY_MS` (used by tests to shorten the window).
 */
export const CAP_RETRY_DELAY_MS = ((): number => {
  const n = Number(process.env.TIKTOK_CAP_RETRY_DELAY_MS);
  return Number.isFinite(n) && n > 0 ? n : 24 * 60 * 60 * 1000 + 30 * 60 * 1000;
})();

export interface CapRetrySchedule {
  /** True iff a new automatic attempt was scheduled by this call. */
  scheduled: boolean;
  /** When the next attempt is due (null when not scheduled / budget exhausted). */
  nextAt: Date | null;
}

/**
 * Schedule the next automatic cap-retry for a target IF it is still eligible.
 *
 * Eligible means: the target is still FAILED (never resurrect one that has since
 * published / been cancelled / manually retried) AND it has not exhausted its
 * automatic-retry budget. When the budget is spent we clear any stale
 * `autoRetryAt` and leave the target FAILED for a human/manual retry.
 *
 * Idempotent-ish: each successful schedule bumps `autoRetryCount`, which is what
 * bounds the loop — see the count walk-through in the module docs.
 */
export async function scheduleCapRetryIfEligible(
  targetId: string,
  now: number = Date.now(),
): Promise<CapRetrySchedule> {
  const target = await prisma.postTarget.findUnique({
    where: { id: targetId },
    select: { status: true, autoRetryCount: true },
  });

  // Only a still-FAILED target is eligible. If it has since published, been
  // cancelled, or is mid-flight (PUBLISHING), do nothing.
  if (!target || target.status !== "FAILED") {
    return { scheduled: false, nextAt: null };
  }

  if (target.autoRetryCount >= MAX_CAP_AUTO_RETRIES) {
    // Budget exhausted — clear any stale schedule so the sweep won't pick it up
    // again, and leave it FAILED for a manual retry.
    await prisma.postTarget.update({
      where: { id: targetId },
      data: { autoRetryAt: null },
    });
    return { scheduled: false, nextAt: null };
  }

  const nextAt = new Date(now + CAP_RETRY_DELAY_MS);
  await prisma.postTarget.update({
    where: { id: targetId },
    data: { autoRetryAt: nextAt, autoRetryCount: { increment: 1 } },
  });
  return { scheduled: true, nextAt };
}
