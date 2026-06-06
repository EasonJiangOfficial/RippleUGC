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
  const stale = Object.entries(all.services).filter(([, s]) => s.stale);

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
  };
}
