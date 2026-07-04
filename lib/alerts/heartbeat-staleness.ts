/**
 * Heartbeat-staleness check (post-mortem #19).
 *
 * The existing `attachWorkerEventAlerts` wires `failed` + `stalled` events,
 * but those only fire when a worker is RUNNING and saw a job fail. If a
 * worker is fully down (Redis disconnect, process crashed before BullMQ
 * could reconnect, replica unscheduled), no event fires — silence.
 *
 * The fix: walk the heartbeat hash, compare each service's `lastRunAt` to
 * its `STALE_THRESHOLDS` cadence, and file a CRITICAL alert when older.
 *
 * Called from a periodic cron (every 15 min) — see `worker/index.ts`. The
 * 15-min cadence is the right compromise: tight enough to detect a dead
 * worker within one cycle, loose enough that the cron + Redis read load is
 * negligible.
 */
import { readAllHeartbeats } from "@/lib/worker-heartbeat";
import { recordAlert } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";

export interface StaleHeartbeatReport {
  scanned: number;
  staleCount: number;
  staleServices: string[];
  /** Stale services skipped because their feature is intentionally OFF. */
  skippedDisabled: string[];
}

/**
 * Services that are intentionally OFF right now and therefore NEVER write a
 * heartbeat — so their staleness is BY DESIGN, not a dead worker. Alerting on
 * them produces permanent false-positive CRITICALs (the
 * `auto-refresh-views`/`engagement-bot` rows that buried the System Health
 * feed). Fails OPEN: if a flag/setting can't be read, the service is treated
 * as enabled so a genuinely-dead worker still alerts.
 */
async function disabledServiceNames(): Promise<Set<string>> {
  const disabled = new Set<string>();

  // Warmup + engagement bot run only behind the global warmup flag. Read it in
  // its own try so a throwing flag module can't abort the whole staleness
  // check — fail open (Codex review).
  try {
    const { WARMUP_FEATURE_ENABLED } = await import("@/lib/feature-flags");
    if (!WARMUP_FEATURE_ENABLED) disabled.add("engagement-bot");
  } catch {
    // Unreadable flag → fail open (still alert on a genuinely-stale heartbeat).
  }

  // Daily auto view-sync is gated on a site setting; when off, the
  // auto-refresh-views cron returns before ever writing a heartbeat.
  try {
    const { getSiteSettings } = await import("@/lib/site-settings");
    const settings = await getSiteSettings();
    if (!settings.autoRefreshEnabled) disabled.add("auto-refresh-views");
    if (
      !settings.autoRefreshEnabled &&
      !settings.inspirationAutoRefresh
    ) {
      disabled.add("refresh-orchestrator");
    }
    if (!settings.inspirationAutoRefresh) disabled.add("inspiration-scraper");
  } catch {
    // Unreadable settings → fail open (still alert): a false CRITICAL beats
    // silently hiding a real dead worker.
  }

  return disabled;
}

/**
 * Scan all heartbeats and file a CRITICAL alert for each stale service.
 *
 * `recordAlert` is fingerprint-deduped, so re-running this check every 15
 * min while a service is down increments occurrenceCount on a single row
 * rather than creating new rows. When the service recovers (lastRunAt
 * refreshes), the next tick will NOT fire an alert; admin must manually
 * resolve the row in the UI.
 */
export async function checkHeartbeatStaleness(): Promise<StaleHeartbeatReport> {
  const all = await readAllHeartbeats();
  const disabled = await disabledServiceNames();
  const allStale = Object.entries(all.services).filter(([, s]) => s.stale);
  // Skip services that are stale only because their feature is turned OFF.
  const stale = allStale.filter(([name]) => !disabled.has(name));
  const skippedDisabled = allStale
    .filter(([name]) => disabled.has(name))
    .map(([name]) => name);

  for (const [serviceName, heartbeat] of stale) {
    const ageMin = Math.round(
      (Date.now() - new Date(heartbeat.lastRunAt).getTime()) / 60_000,
    );
    await recordAlert({
      severity: "CRITICAL",
      // A stale heartbeat means the worker is down — file it under the
      // internal-alerts source, NOT cron/alert-cleanup (a copy-paste that
      // mislabelled dead-worker alerts as cleanup-cron alerts and hid them
      // from the heartbeat view in the System Health tab).
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_STALLED,
      message: `Service ${serviceName} heartbeat is stale by ${ageMin} min — worker may be down or Redis-disconnected`,
      context: {
        service: serviceName,
        lastRunAt: heartbeat.lastRunAt,
        ageMinutes: ageMin,
        lastStatus: heartbeat.status,
        lastMessage: heartbeat.message,
      },
      entityType: "ServiceHeartbeat",
      entityId: serviceName,
    });
  }

  return {
    scanned: Object.keys(all.services).length,
    staleCount: stale.length,
    staleServices: stale.map(([name]) => name),
    skippedDisabled,
  };
}
