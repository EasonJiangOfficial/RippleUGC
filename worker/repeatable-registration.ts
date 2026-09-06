/**
 * `keepRegistered` — a boot-time repeatable registration that retries itself.
 *
 * ═══ THE GAP THIS EXISTS TO CLOSE (QA A8) ══════════════════════════════════
 * Five enrich modules (trend-ingest, trend-enrich, popular-creator-enrich,
 * popular-creator-daily-sync, format-discover) register their BullMQ
 * repeatable ONCE, at module load, inside `withCronLock`. Both halves of that
 * sentence are the problem:
 *
 *   · ONCE. Nothing retries it. Whatever the queue looks like at the end of
 *     that single attempt is what it looks like until the next deploy.
 *   · `withCronLock` FAILS CLOSED on a Redis error — lib/cron-lock.ts warns
 *     and returns `{ ran: false }` without throwing (so the `.catch` on the
 *     call site never fires either). A Redis blip during boot is therefore
 *     indistinguishable from "another replica has it", and the result is a
 *     queue with ZERO repeatables and nothing that ever notices.
 *
 * A Railway redeploy is exactly when Redis is most likely to blip and exactly
 * when every replica boots at once, so the failure mode is correlated with its
 * own trigger. WHAT THE CREATOR SEES: trends and popular-creator data quietly
 * stop refreshing, with no error anywhere, until someone deploys again.
 *
 * ═══ THE FIX, AND WHY IT IS THIS SMALL ═════════════════════════════════════
 * Re-run the SAME registration on an interval. Each body is already:
 *   · single-flight across replicas (its own `withCronLock`),
 *   · remove-only-stale (it deletes only repeatables of ITS job name whose
 *     `every` no longer matches), and
 *   · a no-op when a correct repeatable is already present.
 * So running it again costs one cheap Redis read and cannot flap a healthy
 * schedule. There is no retry state machine, no backoff, no "did it work"
 * bookkeeping to get wrong — the operation is idempotent, so the recovery is
 * just "do it again on a timer".
 *
 * ponytail: fixed 15-minute interval, not exponential backoff. The worst case
 * is 15 minutes of a missing repeatable after a Redis outage; per-module
 * tuning is the upgrade path if a queue ever needs tighter.
 */

/** How often a registration re-asserts itself. */
export const REPEATABLE_REREGISTER_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Run `attempt` now, then every {@link REPEATABLE_REREGISTER_INTERVAL_MS}
 * for the life of the process. Never throws and never rejects: a failed
 * attempt is logged and the next tick retries it.
 *
 * Returns the FIRST attempt's promise so a test can await boot registration
 * (see the `EnvironmentTeardownError` note on each call site) — the interval
 * itself is deliberately not awaited by anyone.
 */
export function keepRegistered(
  label: string,
  attempt: () => Promise<unknown>,
): Promise<void> {
  const once = async () => {
    try {
      await attempt();
    } catch (err) {
      console.error(`[${label}] Failed to register repeatable job:`, err);
    }
  };
  const timer = setInterval(() => {
    void once();
  }, REPEATABLE_REREGISTER_INTERVAL_MS);
  // The worker holds itself open with its BullMQ connections; this timer must
  // not be the reason a short-lived import (a test, a one-off script) hangs.
  timer.unref?.();
  return once();
}
