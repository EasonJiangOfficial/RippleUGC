/**
 * Same-day ERROR-RETRY catch-up for the inspiration-refresh sub-job — FIX 4
 * of the inspiration-scrape-retry branch.
 *
 * THE BUG: `decideRefreshOrchestrator` / `shouldRunAutoRefresh`
 * (lib/refresh-orchestrator.ts / lib/auto-refresh-schedule.ts) gate the
 * unified hourly refresh-orchestrator tick on ONE SHARED heartbeat
 * (`refresh-orchestrator`), and treat ANY same-day completion — ok OR error —
 * as "the day is done". That is the deliberately correct behavior for the
 * HEAVY, rate-limited auto-refresh-views job: a same-day retry of a failed
 * all-user sync risks worsening provider rate-limit bans (see
 * lib/auto-refresh-schedule.ts's docstring + its own
 * "no same-day retry storm" test — both intentionally UNCHANGED by this
 * module).
 *
 * But before this fix, inspiration-refresh shared that SAME gate. One errored
 * morning tick (say `runInspirationRefreshJob` threw enqueueing) stamped the
 * shared heartbeat and silently blocked EVERY later same-day attempt at
 * inspiration-refresh too — even a transient hiccup (a DB blip, a worker
 * restart mid-tick, a Redis lock miss) that would have self-healed on the
 * very next hourly tick. The scraper then sat stale until tomorrow's tick,
 * for a failure that had nothing to do with rate limits.
 *
 * THE FIX: this module is a SEPARATE, ADDITIVE decision — never a
 * replacement for decideRefreshOrchestrator. worker/refresh-orchestrator-tick.ts
 * calls `decideInspirationErrorRetry` ONLY when the main orchestrator gate
 * has already said "skip — already ran today", using inspiration-refresh's
 * OWN run-tracking (the `inspiration-scraper` heartbeat's status + a same-day
 * error-retry counter) instead of the shared orchestrator heartbeat. Bounded
 * to `INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS` same-day retries (the next
 * attempt rides the next hourly tick — this module has no timer of its own)
 * so a PERSISTENT failure alerts and then waits for tomorrow rather than
 * hot-looping the hourly tick forever.
 *
 * Pure, side-effect-free — unit-tested in isolation (see
 * __tests__/lib/inspiration-error-retry.test.ts).
 */

/**
 * Max same-day retries after an errored inspiration-refresh run, before
 * giving up until tomorrow. The caller fires an ops alert the moment the
 * count reaches this cap — "a few attempts", not an unbounded hourly retry.
 */
export const INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS = 3;

export type InspirationErrorRetryRunReason = "error-retry";
export type InspirationErrorRetrySkipReason =
  | "not-errored-today"
  | "retries-exhausted";

export type InspirationErrorRetryDecision =
  | { run: true; reason: InspirationErrorRetryRunReason; attempt: number }
  | { run: false; reason: InspirationErrorRetrySkipReason };

export interface InspirationErrorRetryInput {
  /** Current time. */
  now: Date;
  /** `lastRunAt` from the `inspiration-scraper` heartbeat, or `null` if it has never written one. */
  lastRunAt: Date | null;
  /**
   * `status` from the `inspiration-scraper` heartbeat as of `lastRunAt`, or
   * `null` if there is no heartbeat. `"running"` is treated the same as
   * "not errored" — this decision only ever retries a run that actually
   * finished in error, never one that may still be in flight.
   */
  lastStatus: "ok" | "error" | "running" | null;
  /**
   * Same-day error-retry attempts already made (0 if none yet today, or the
   * last heartbeat is from a different day — the caller need not reset this
   * itself; the day-boundary check below ignores it whenever `lastRunAt`
   * isn't today).
   */
  errorRetryCount: number;
}

/** True when `a` and `b` fall on the same calendar day in UTC. */
function isSameUtcDay(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

/**
 * Decide whether inspiration-refresh should get a bounded same-day catch-up
 * retry, given the shared refresh-orchestrator gate has already reported
 * "skip — already ran today" for this UTC day.
 *
 * Rules (evaluated in order):
 *   1. No same-day `inspiration-scraper` heartbeat (never written, or from an
 *      earlier UTC day)                         → skip ("not-errored-today").
 *   2. Today's last status was "ok" (a run already succeeded today) or
 *      "running" (an attempt may still be in flight — never overlap it)
 *                                                → skip ("not-errored-today").
 *   3. Today's last status was "error" and `errorRetryCount` is under the
 *      cap                                      → run ("error-retry"),
 *      `attempt` = `errorRetryCount + 1`.
 *   4. Today's last status was "error" and `errorRetryCount` has reached
 *      `INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS`   → skip ("retries-exhausted")
 *      — the caller fires an ops alert the moment the count crosses the cap.
 */
export function decideInspirationErrorRetry(
  input: InspirationErrorRetryInput,
): InspirationErrorRetryDecision {
  const { now, lastRunAt, lastStatus, errorRetryCount } = input;

  if (lastRunAt == null || !isSameUtcDay(lastRunAt, now)) {
    return { run: false, reason: "not-errored-today" };
  }

  if (lastStatus !== "error") {
    return { run: false, reason: "not-errored-today" };
  }

  if (errorRetryCount >= INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS) {
    return { run: false, reason: "retries-exhausted" };
  }

  return { run: true, reason: "error-retry", attempt: errorRetryCount + 1 };
}
