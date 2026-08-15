/**
 * Scheduling policy for auto-retrying a TikTok target that failed with
 * `reached_active_user_cap`.
 *
 * WHAT THE CAP ACTUALLY IS (corrected 2026-08-15 against TikTok's Content
 * Posting API guidelines — the previous version of this file described it
 * wrongly, and the wrong model shipped both wrong copy AND a useless cadence)
 * ────────────────────────────────────────────────────────────────────────────
 * It is a limit on the number of DISTINCT USERS that may post through ONE API
 * CLIENT in a rolling 24-hour window (5 for an UNAUDITED client). It is:
 *   - SHARED by every creator posting through Post for Me's TikTok client, and
 *   - NOT a per-creator posting-frequency limit.
 * It is lifted by getting the client AUDITED / requesting a quota increase —
 * NOT by waiting. Production proof: one owner target failed on Aug 13, Aug 14
 * AND Aug 15. A per-creator 24h window would have let one of those through.
 *
 * WHY THE CADENCE IS MINUTES, NOT A DAY
 * ─────────────────────────────────────
 * Because the cap is a shared POOL of user slots, slots free up continuously as
 * other creators' 24h windows roll off. A retry a few minutes later has a real
 * chance; one attempt per day has almost none (and burned three days for the
 * owner). So: first re-attempt ~{@link CAP_RETRY_BASE_DELAY_MS} after the
 * failure, doubling to a {@link CAP_RETRY_MAX_DELAY_MS} ceiling, bounded by
 * {@link MAX_CAP_AUTO_RETRIES} attempts (~12.5h total at the defaults).
 *
 * WHY IT IS BOUNDED
 * ─────────────────
 * A permanently-full quota plus an unbounded retry loop is a rate multiplier.
 * When the budget is spent the target stays FAILED and the creator is told,
 * once, that this now needs RIPPLE to act (raise the cap with TikTok) — see
 * {@link notifyCapRetryExhausted}. Never a silent give-up, and never a state
 * that still claims a retry is coming (`autoRetryAt` is cleared).
 *
 * HOW
 * ───
 * Two `PostTarget` columns drive it:
 *   - `autoRetryAt`    — earliest time the auto-retry cron may re-attempt this
 *                        target (null = nothing scheduled).
 *   - `autoRetryCount` — how many automatic retries have been SCHEDULED, so a
 *                        persistently-capped target can't auto-retry forever.
 *
 * {@link scheduleCapRetryIfEligible} is called wherever a cap failure is
 * observed (the worker's initial publish loop, batch-publish, and
 * `retryPublishTarget`'s cap branch — which covers the manual "Retry" button,
 * the email retry link, AND the cron's own re-attempts). The cron
 * ({@link import("./cap-retry-sweep").recoverCapDeferredTargets}) picks up due
 * targets and replays them through the same `retryPublishTarget` engine the
 * manual button uses. That cron ticks every 5 minutes, which is what makes a
 * 5-minute first re-attempt actually land.
 */
import { prisma } from "@/lib/prisma";
import { notifyCapRetryGaveUp } from "@/lib/notification-service";

/**
 * Hard ceiling on the automatic-retry budget. An env override can LOWER it
 * (down to 0 = disabled) but never raise it: an over-generous
 * `TIKTOK_CAP_MAX_AUTO_RETRIES=500` must not turn a bounded recovery into an
 * unbounded loop against a quota that may be permanently full.
 */
const CAP_AUTO_RETRY_HARD_MAX = 10;

/**
 * Max number of AUTOMATIC retries for a single capped target. With the
 * escalating delays below that spans ~12.5h (5m + 10m + 20m + 40m + 80m +
 * 5 × 120m). If a dozen attempts across half a day never found a free user
 * slot, the client's quota is saturated and only a TikTok quota increase /
 * audit fixes it — a human at Ripple, not more retries. Overridable via
 * `TIKTOK_CAP_MAX_AUTO_RETRIES`, clamped to [0, {@link CAP_AUTO_RETRY_HARD_MAX}].
 */
export const MAX_CAP_AUTO_RETRIES = ((): number => {
  const n = Number(process.env.TIKTOK_CAP_MAX_AUTO_RETRIES);
  return Number.isInteger(n) && n >= 0
    ? Math.min(n, CAP_AUTO_RETRY_HARD_MAX)
    : CAP_AUTO_RETRY_HARD_MAX;
})();

/**
 * Delay before the FIRST automatic attempt — deliberately minutes, so the post
 * still lands near the slot the creator scheduled it for. Doubles per attempt
 * (see {@link capRetryDelayMs}). Overridable via `TIKTOK_CAP_RETRY_DELAY_MS`
 * (tests shorten it).
 */
export const CAP_RETRY_BASE_DELAY_MS = ((): number => {
  const n = Number(process.env.TIKTOK_CAP_RETRY_DELAY_MS);
  return Number.isFinite(n) && n > 0 ? n : 5 * 60 * 1000;
})();

/** Ceiling on any single wait, so the backoff never drifts back to a day. */
export const CAP_RETRY_MAX_DELAY_MS = 2 * 60 * 60 * 1000;

/**
 * Wait before the next attempt given how many automatic retries have already
 * been scheduled: base × 2^n, capped. Defaults: 5m → 10m → 20m → 40m → 80m →
 * 120m → 120m …
 */
export function capRetryDelayMs(retriesAlreadyScheduled: number): number {
  const n = Math.max(0, Math.floor(retriesAlreadyScheduled));
  return Math.min(CAP_RETRY_MAX_DELAY_MS, CAP_RETRY_BASE_DELAY_MS * 2 ** n);
}

export interface CapRetrySchedule {
  /** True iff a new automatic attempt was scheduled by this call. */
  scheduled: boolean;
  /** When the next attempt is due (null when nothing is pending). */
  nextAt: Date | null;
  /**
   * True when the target was eligible in kind (still FAILED) but its automatic
   * budget is spent — the caller must surface the honest terminal state exactly
   * once via {@link notifyCapRetryExhausted}.
   */
  exhausted: boolean;
}

/**
 * Schedule the next automatic cap-retry for a target IF it is still eligible.
 *
 * Eligible means: still FAILED (never resurrect one that has since published /
 * been cancelled / is mid-flight) AND automatic budget remaining. When the
 * budget is spent we clear any stale `autoRetryAt` (so nothing keeps promising
 * a retry) and report `exhausted`.
 *
 * IDEMPOTENT ACROSS OVERLAPPING TICKS: the write is a conditional `updateMany`
 * that only fires when the row has NO pending future `autoRetryAt` and is still
 * under budget. Two concurrent callers (two cron replicas, or a cron tick
 * racing a creator's manual Retry) therefore queue ONE retry, not two — the
 * loser sees `count === 0` and reports nothing scheduled instead of stacking a
 * second attempt and double-incrementing the budget.
 */
export async function scheduleCapRetryIfEligible(
  targetId: string,
  now: number = Date.now(),
): Promise<CapRetrySchedule> {
  const none: CapRetrySchedule = {
    scheduled: false,
    nextAt: null,
    exhausted: false,
  };

  // max=0 fully disables the feature: never auto-retry, and never report
  // `exhausted` (there is nothing to give up on if retries never engaged).
  if (MAX_CAP_AUTO_RETRIES <= 0) return none;

  const target = await prisma.postTarget.findUnique({
    where: { id: targetId },
    select: { status: true, autoRetryCount: true, autoRetryAt: true },
  });

  // Only a still-FAILED target is eligible. If it has since published, been
  // cancelled, or is mid-flight (PUBLISHING), do nothing.
  if (!target || target.status !== "FAILED") return none;

  if (target.autoRetryCount >= MAX_CAP_AUTO_RETRIES) {
    // Budget exhausted — clear any stale schedule so neither the sweep nor the
    // UI keeps claiming a retry is coming, and leave the target FAILED.
    await prisma.postTarget.update({
      where: { id: targetId },
      data: { autoRetryAt: null },
    });
    return { scheduled: false, nextAt: null, exhausted: true };
  }

  // Already queued (by a concurrent tick, or by the failure that queued it in
  // the first place) — report it, don't stack a second attempt.
  if (target.autoRetryAt && target.autoRetryAt.getTime() > now) {
    return { scheduled: false, nextAt: target.autoRetryAt, exhausted: false };
  }

  const nextAt = new Date(now + capRetryDelayMs(target.autoRetryCount));
  const claimed = await prisma.postTarget.updateMany({
    where: {
      id: targetId,
      status: "FAILED",
      autoRetryCount: { lt: MAX_CAP_AUTO_RETRIES },
      // Nothing pending: either never scheduled, or the due time has already
      // passed (a schedule the sweep never got to). A concurrent winner writes
      // a FUTURE time, which fails both arms — so only one caller can claim.
      OR: [{ autoRetryAt: null }, { autoRetryAt: { lte: new Date(now) } }],
    },
    data: { autoRetryAt: nextAt, autoRetryCount: { increment: 1 } },
  });
  if (claimed.count === 0) return none; // lost the race; the winner owns it

  return { scheduled: true, nextAt, exhausted: false };
}

/** Human "in ~5 min" / "in ~2 h" for the retry copy below. */
function inAbout(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  return mins >= 60 ? `~${Math.round(mins / 60)} h` : `~${mins} min`;
}

/**
 * Activity-Log copy for "still capped, another attempt is queued".
 *
 * TRUE by construction: names the cap as APP-WIDE, clears the creator's account
 * and video of blame, and promises only the next ATTEMPT — never a reset time
 * we cannot guarantee. Exported so the worker's initial-publish cap branch can
 * adopt the same words (see the follow-up note in retry-publish.ts) instead of
 * drifting back into a second, wrong explanation of the same limit.
 */
export function capRetryPendingMessage(
  label: string,
  nextAt: Date,
  now: number = Date.now(),
): string {
  return (
    `TikTok's posting cap is full, so ${label} could not go out. ` +
    `That cap limits how many creators can post through Ripple's TikTok app in a 24-hour window. ` +
    `It is not a limit on this account, and nothing is wrong with this video. ` +
    `Ripple will try again in ${inAbout(nextAt.getTime() - now)}.`
  );
}

/** Activity-Log copy for "we stopped retrying; this now needs Ripple". */
export function capRetryExhaustedMessage(label: string): string {
  return (
    `Ripple retried ${label} ${MAX_CAP_AUTO_RETRIES} times and TikTok's posting cap was still full. ` +
    `Automatic retries have stopped. This cap is on Ripple's TikTok app, not on this account: ` +
    `Ripple has to raise it with TikTok before this post can go out. Nothing to fix on your side.`
  );
}

/** Params for {@link notifyCapRetryExhausted}. */
export interface CapRetryExhaustedParams {
  userId: string;
  /** ScheduledPost id — the Activity-Log + notification link target. */
  postId: string;
  /** The exhausted PostTarget — dedupe key for the give-up notification. */
  targetId: string;
  /** "<PLATFORM> @<username>" for the human-readable Activity-Log line. */
  label: string;
}

/**
 * Fire the ONE-TIME honest terminal signals for a target whose cap-retry budget
 * is spent: a WARN Activity-Log line plus the in-app give-up notification.
 *
 * Best-effort end-to-end — a notification hiccup must never change a publish or
 * retry outcome, so callers need no try/catch of their own.
 *
 * ponytail: dedupe is "an identical WARN line already exists for this post", not
 * the per-episode boundary transient-retry.ts uses. Consequence: a target that
 * exhausts, republishes, then exhausts AGAIN logs only once. Upgrade to that
 * `publishedAt`-vs-log-time episode check if it ever happens for real.
 */
export async function notifyCapRetryExhausted(
  params: CapRetryExhaustedParams,
): Promise<void> {
  const { userId, postId, targetId, label } = params;
  const message = capRetryExhaustedMessage(label);

  const already = await prisma.postLog
    .findFirst({
      where: { scheduledPostId: postId, level: "WARN", message },
      select: { id: true },
    })
    .catch(() => null);

  if (!already) {
    await prisma.postLog
      .create({ data: { scheduledPostId: postId, level: "WARN", message } })
      .catch((e) =>
        console.error(
          `[cap-retry] failed to write exhaustion log for target ${targetId}:`,
          e instanceof Error ? e.message : e,
        ),
      );
  }

  await notifyCapRetryGaveUp({ userId, postId, targetId }).catch((e) =>
    console.error(
      `[cap-retry] failed to send cap give-up notification for target ${targetId}:`,
      e instanceof Error ? e.message : e,
    ),
  );
}
