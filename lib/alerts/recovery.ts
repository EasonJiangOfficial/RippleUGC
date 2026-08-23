/**
 * `noteAlertRecovery` — the CLOSE half of the alert lifecycle.
 *
 * THE PROBLEM. `recordAlert` has 263 call sites; `resolveAlert` has 14. Nothing
 * structural keeps the two in step, so an alert class is born unclosable unless
 * someone remembers to write the paired call. The result is an error board
 * where 33 of 47 open groups have no automatic way to close — a board that
 * fills with conditions that stopped being true weeks ago and buries the one
 * that is still true. (`lib/alerts/auto-resolve.ts` closes 4 opt-in classes on
 * a staleness timer; that is the only other closer.)
 *
 * THE SIGNAL. The most reliable evidence a failure condition ended is that the
 * SAME code path ran again and succeeded. That signal exists already, in the
 * exact places `recordAlert` is wired — every `recordAlert` in a catch block
 * has a matching success path a few lines up. This module turns that success
 * into a close, and `lib/alerts/wrappers.ts` + the cron wrapper apply it at the
 * three seams that cover most of the 263 sites at once, so the two halves
 * cannot drift again.
 *
 * WHY IT NEEDS A FLAP GUARD. A naive "success ⇒ resolve" is wrong for a class
 * that fails intermittently at volume. `worker/scrape-creator/SCRAPE_FAILED`
 * has 888 occurrences and interleaves successes and failures continuously;
 * resolving on each success would thrash the row resolve→reopen→resolve
 * thousands of times, and because `recordAlert`'s ON CONFLICT clears
 * `lastDigestedAt` on every reopen, each cycle would re-notify the incident by
 * email. So a success only closes a row that has ALSO been quiet for
 * RECOVERY_QUIET_MS. Read together the two conditions say: "this path has not
 * failed for an hour, AND it demonstrably still runs" — which is strictly more
 * than the staleness sweep's "quiet for N days" can ever know, since quiet
 * there may just mean nothing re-ran (the `worker/match-videos` case).
 *
 * WHY IT REFUSES CRITICALs. This is INFERRED evidence: the success proves the
 * fingerprinted (source, code) path works, not that every condition ever filed
 * under that fingerprint cleared. `worker/process/WORKER_UNHANDLED_ERROR`, for
 * instance, is filed by both a cron failure and a process-level
 * `uncaughtException` — a healthy cron tick must not be allowed to close the
 * uncaught-exception CRITICAL. Callers that positively RE-EVALUATE their
 * condition (capacity headroom, ASR budget, a successful kill-switch read) call
 * `resolveAlert`/`resolveAlertClass` directly instead and MAY close a CRITICAL,
 * exactly as `checkHeartbeatStaleness` already does.
 *
 * REOPENING remains automatic and immediate — `recordAlert`'s ON CONFLICT
 * clears `resolvedAt` and bumps `reopenCount` on the very next occurrence — so
 * a wrong close costs one row-flip, never a suppressed alert.
 */
import { computeFingerprint, resolveAlert } from "./record";
import type { AlertCode, AlertSource } from "./registry";

/**
 * A row must have been quiet this long before a success may close it. One hour
 * is well above the retry/backoff window of every queue in this codebase, so a
 * job that is genuinely flapping keeps `lastSeenAt` fresh and stays open.
 */
export const RECOVERY_QUIET_MS = 60 * 60 * 1000;

/** Audit label so the admin feed distinguishes this from `auto/stale`. */
export const RECOVERY_RESOLVED_BY_PREFIX = "auto/recovered";

/** Severities a mere success is never strong enough to close. */
const NEVER_ON_SUCCESS = ["CRITICAL"] as const;

/**
 * How long a process waits before re-attempting the resolve for the same
 * fingerprint. The `quietForMs` filter means the UPDATE matches nothing on the
 * overwhelming majority of runs, so without this a busy queue would spend one
 * pointless round trip per job. Per-process and best-effort by design: a
 * duplicate attempt from another replica is a no-op, so no Redis coordination
 * is warranted.
 */
const ATTEMPT_INTERVAL_MS = 5 * 60 * 1000;

/** fingerprint → last attempt timestamp. Bounded by the number of (source, code) pairs. */
const lastAttemptAt = new Map<string, number>();

/** Test seam — drops the per-process attempt throttle. */
export function __resetRecoveryThrottle(): void {
  lastAttemptAt.clear();
}

export interface NoteAlertRecoveryInput {
  source: AlertSource;
  code: AlertCode;
  /** MUST match the paired `recordAlert`'s entity pointer, or it targets no row. */
  entityType?: string;
  entityId?: string;
}

/**
 * Record that the (source, code) path just succeeded, closing its open alert if
 * it has also been quiet for {@link RECOVERY_QUIET_MS}.
 *
 * Never throws and never awaits anything unbounded — callers on a hot success
 * path may `void` it. Returns the number of rows closed (0 is the normal case).
 */
export async function noteAlertRecovery(
  input: NoteAlertRecoveryInput,
): Promise<number> {
  const fingerprint = computeFingerprint(
    input.source,
    input.code,
    input.entityType,
    input.entityId,
  );
  const now = Date.now();
  const previous = lastAttemptAt.get(fingerprint);
  if (previous !== undefined && now - previous < ATTEMPT_INTERVAL_MS) return 0;
  lastAttemptAt.set(fingerprint, now);

  return resolveAlert({
    source: input.source,
    code: input.code,
    entityType: input.entityType,
    entityId: input.entityId,
    resolvedBy: `${RECOVERY_RESOLVED_BY_PREFIX}/${input.source}`,
    quietForMs: RECOVERY_QUIET_MS,
    excludeSeverities: NEVER_ON_SUCCESS,
  });
}
