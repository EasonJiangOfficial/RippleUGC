/**
 * Pure scheduling decision for daily UTC-hour crons that self-gate on an
 * admin-configured hour with same-day catch-up:
 *   - `refresh-orchestrator` (heartbeat: `refresh-orchestrator`)
 *   - legacy: `auto-refresh-views`, `inspiration-refresh` (delegate during transition)
 *
 * The cron in `worker/index.ts` ticks HOURLY (`"0 * * * *"`) and self-gates on
 * the admin-configured UTC hour (`SiteSettings.autoRefreshHour`) so that an
 * admin hour change takes effect the SAME day without a worker restart.
 *
 * The original gate ran ONLY on the exact `targetHour` tick
 * (`if (currentHour !== targetHour) return;`) and wrote no heartbeat on any
 * other hour. That made the whole daily run — and its heartbeat — depend on a
 * single tick firing successfully. If that one tick was lost because the worker
 * was mid-redeploy/restart at ~HH:00, a Redis blip made the cron lock fail
 * closed for that tick, or the replica simply was not scheduled at HH:00, then
 * the entire day's refresh was skipped and NO heartbeat was written. node-cron
 * does not re-fire a missed tick, so the `auto-refresh-views` service went
 * SILENTLY stale for ~24h until the next day's tick — the observed outage.
 *
 * This decision adds same-day CATCH-UP: on any hour at or after the target hour
 * on a given UTC day, run if today's refresh has not completed yet (detected
 * from the service's own heartbeat `lastRunAt`). Exactly one completed run per
 * UTC day (whether it finished "ok" or "error") marks the day done, so the
 * heavy, rate-limited all-user sync never runs more than once per day, while a
 * missed target-hour tick still heals within the hour.
 *
 * Kept as a standalone, side-effect-free module so it is unit-testable in
 * isolation — importing `worker/index.ts` would boot every cron + BullMQ worker.
 */

export type AutoRefreshRunReason = "due" | "catchup";
export type AutoRefreshSkipReason =
  | "disabled"
  | "invalid-hour"
  | "before-window"
  | "already-ran-today";

export type AutoRefreshDecision =
  | { run: true; reason: AutoRefreshRunReason }
  | { run: false; reason: AutoRefreshSkipReason };

/** Next configured UTC refresh window after a completed provider pass.
 * Before today's window it remains due today; at/after the window the next
 * eligible run is tomorrow. The frequent cron supplies same-day catch-up. */
export function nextAutoRefreshWindow(now: Date, targetHour: number): Date {
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(targetHour) ||
    targetHour < 0 ||
    targetHour > 23
  ) throw new Error("Invalid auto-refresh window");
  const candidate = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    targetHour,
  ));
  if (candidate > now) return candidate;
  candidate.setUTCDate(candidate.getUTCDate() + 1);
  return candidate;
}

export interface AutoRefreshScheduleInput {
  /** `SiteSettings.autoRefreshEnabled` — master on/off toggle. */
  enabled: boolean;
  /** `SiteSettings.autoRefreshHour` — target UTC hour (0-23). */
  targetHour: number;
  /** Current time (UTC hour is read from this). */
  now: Date;
  /**
   * `lastRunAt` from the orchestrator/legacy heartbeat, or `null` if the
   * service has never written one / it could not be read. `null` is treated as
   * "not run today" so a heartbeat-read blip errs toward RUNNING (availability)
   * rather than skipping — the cron lock already prevents concurrent runs.
   */
  lastRunAt: Date | null;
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
 * Decide whether this hourly tick should run the daily all-user view refresh.
 *
 * Rules (evaluated in order):
 *   1. Disabled                       → skip ("disabled").
 *   2. targetHour not an int in 0-23  → skip ("invalid-hour") — a corrupt
 *      setting must not make the cron run every hour.
 *   3. currentHour < targetHour       → skip ("before-window"): today's window
 *      has not opened yet.
 *   4. Already ran today (ok OR error)→ skip ("already-ran-today"): the day is
 *      done; never re-run the heavy, rate-limited sync (a same-day retry of a
 *      failed run could worsen provider rate-limit bans — the error heartbeat
 *      already surfaces the failure, and it retries on the next UTC day).
 *   5. Otherwise                      → run: "due" at the target hour, "catchup"
 *      on any later hour of the same UTC day (a missed target-hour tick).
 */
export function shouldRunAutoRefresh(
  input: AutoRefreshScheduleInput,
): AutoRefreshDecision {
  const { enabled, targetHour, now, lastRunAt } = input;

  if (!enabled) return { run: false, reason: "disabled" };

  if (!Number.isInteger(targetHour) || targetHour < 0 || targetHour > 23) {
    return { run: false, reason: "invalid-hour" };
  }

  const currentHour = now.getUTCHours();

  if (currentHour < targetHour) return { run: false, reason: "before-window" };

  if (lastRunAt != null && isSameUtcDay(lastRunAt, now)) {
    return { run: false, reason: "already-ran-today" };
  }

  return {
    run: true,
    reason: currentHour === targetHour ? "due" : "catchup",
  };
}

/**
 * True when today's auto-refresh-views heartbeat is an error from
 * `getSiteSettings` itself — the heavy sync never started. A mid-sync
 * failure must NOT match (same-day retry of a started all-user sync can
 * worsen provider rate limits). Production stored the raw Prisma banner
 * `Invalid prisma.siteSettings.findUnique() invocation`; new writes
 * prefix `settings-load-failed:`.
 */
export function isAutoRefreshSettingsLoadFailure(
  message: string | undefined,
): boolean {
  if (!message) return false;
  return (
    message.includes("settings-load-failed") ||
    message.includes("prisma.siteSettings.findUnique")
  );
}
