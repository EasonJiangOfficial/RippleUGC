import { CRON_REGISTRY, type CronJobName } from "@/lib/worker/cron-registry";
import { evaluateCronObservation, readCronObservations } from "@/lib/worker/cron-observations";
import { probeStorageRead } from "./storage-probe";
import { recordAlert, resolveAlert } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";

export async function runOperationalProbes(observer: string) {
  const [snapshot, storage] = await Promise.all([readCronObservations(), probeStorageRead()]);
  const now = Date.now();
  const jobs = Object.keys(CRON_REGISTRY) as CronJobName[];
  const states = jobs.map(job => ({ job, state: evaluateCronObservation(job, snapshot, now) }));
  const failed = states.filter(value => ["missing-registration", "missing-execution", "stale-completion", "threw", "lock-error"].includes(value.state));
  const pending = states.filter(value => value.state === "pending").length;
  const identity = { source: ALERT_SOURCES.INTERNAL_ALERTS, code: ALERT_CODES.WORKER_STALLED, entityType: "CronObservation", entityId: "fleet" };
  if (failed.length) {
    await recordAlert({ ...identity, severity: "ERROR", message: `${failed.length} scheduled jobs have missing or failed execution observations`, context: { jobs: failed } });
  } else if (!pending) await resolveAlert({ ...identity, resolvedBy: "auto/cron-observation-recovery" });

  const storageIdentity = { source: ALERT_SOURCES.INTERNAL_ALERTS, code: ALERT_CODES.STORAGE_READ_HEALTH_FAILED, entityType: "StorageReadProbe", entityId: observer };
  if (storage.status !== "ok") {
    await recordAlert({ ...storageIdentity, severity: storage.status === "error" ? "ERROR" : "WARN", message: `Storage read health is ${storage.status}: ${storage.reason}`, context: storage });
  } else await resolveAlert({ ...storageIdentity, resolvedBy: "auto/storage-read-recovery" });
  return { cron: { expected: jobs.length, failed: failed.length, pending }, storage };
}
