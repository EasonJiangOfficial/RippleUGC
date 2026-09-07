import { checkHeartbeatStaleness } from "./heartbeat-staleness";
import { recordAlert, resolveAlert } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";
import { writeHeartbeat } from "@/lib/worker-heartbeat";
import type { WorkerRole } from "@/lib/worker/roles";

export type HeartbeatMonitorService =
  | "heartbeat-monitor-scheduler"
  | "heartbeat-monitor-inspiration";

/** Each deployed process observes the other. A single-process ALL role runs once. */
export function heartbeatMonitorService(roles: ReadonlySet<WorkerRole>): HeartbeatMonitorService | null {
  if (roles.has("housekeeping")) return "heartbeat-monitor-scheduler";
  if (roles.has("enrich")) return "heartbeat-monitor-inspiration";
  return null;
}

/** No boot/running stamp: only a finished scan is evidence that the monitor works. */
export async function runHeartbeatMonitor(service: HeartbeatMonitorService): Promise<void> {
  const started = Date.now();
  try {
    const report = await checkHeartbeatStaleness();
    if (report.absentServices.length > 0) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        code: ALERT_CODES.WORKER_STALLED,
        message: `${report.absentServices.length} expected service(s) have never written a heartbeat — a worker role may never have booted`,
        context: { absentServices: report.absentServices },
        entityType: "ServiceHeartbeat",
        entityId: "__absent__",
      });
    } else {
      await resolveAlert({
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        code: ALERT_CODES.WORKER_STALLED,
        entityType: "ServiceHeartbeat",
        entityId: "__absent__",
        resolvedBy: "auto/heartbeat-recovery",
      });
    }
    await writeHeartbeat({
      service, status: "ok", lastRunAt: new Date().toISOString(),
      lastDurationMs: Date.now() - started,
      message: `Scanned ${report.scanned}; stale or absent ${report.staleCount}; errors ${report.erroringServices.length}`,
    });
  } catch (error) {
    // Redis may itself be broken. Preserve the original rejection for the
    // outer error handler; a failed error stamp must not turn this into success.
    await writeHeartbeat({
      service, status: "error", lastRunAt: new Date().toISOString(),
      lastDurationMs: Date.now() - started,
      message: "Heartbeat evaluation failed; see worker logs",
    }).catch(() => {});
    throw error;
  }
}
