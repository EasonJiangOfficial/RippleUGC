import { prisma } from "@/lib/prisma";
import { computeFingerprint, recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { sendCapacityWarning } from "@/lib/email/admin-alerts";
import { summarise, type CapacityFinding } from "./evaluate";
import { advanceRuntimeState, type RuntimeMetric, type RuntimeState } from "./runtime-state";
import { boundedRead } from "./runtime-collectors";

const source = ALERT_SOURCES.CRON_CAPACITY_CHECK;
const code = ALERT_CODES.CAPACITY_NEAR_LIMIT;
const entityType = "runtime-capacity";
export type RuntimeStates = Record<string, RuntimeState>;
/** Called under the worker's cron lock. Persist returned state before the next tick.
 * Critical pressure has ONE email path: the existing critical health digest.
 * Warning emails use the existing capacity transport, keyed to a durable alert
 * incident (id + reopenCount). A restart cannot create another warning email.
 */
export async function runRuntimeCapacity(metrics: RuntimeMetric[], previous: RuntimeStates, scope: string, now: number): Promise<RuntimeStates> {
  const next: RuntimeStates = { ...previous };
  for (const metric of metrics) {
    const state = advanceRuntimeState(previous[metric.id], metric, now);
    next[metric.id] = state;
    if (previous[metric.id] && state.lastAt === previous[metric.id].lastAt) continue;
    const pointer = { source, code, entityType, entityId: `${scope}:${metric.id}` };
    const gapPointer = { ...pointer, entityId: `${pointer.entityId}:visibility` };
    if (state.pressure) await emit(metric, state.pressure, pointer);
    else if (state.recovering >= 2) await resolveAlert(pointer);
    if (state.visibilityGap) await emit(metric, "unknown", gapPointer);
    else if (state.readable >= 2) await resolveAlert(gapPointer);
  }
  return next;
}
async function emit(metric: RuntimeMetric, level: "warn" | "crit" | "unknown", pointer: { source: typeof source; code: typeof code; entityType: string; entityId: string }): Promise<void> {
  const pct = metric.used !== null && metric.limit !== null && metric.limit > 0 ? metric.used / metric.limit : null;
  const finding: CapacityFinding = {
    id: metric.id, label: metric.label, unit: metric.unit, period: "absolute", level,
    used: metric.used, limit: metric.limit ?? 0, pct, estimated: metric.estimated ?? false,
    over: pct !== null && pct > 1, runwayDays: null,
  };
  await recordAlert({ ...pointer, severity: level === "crit" ? "CRITICAL" : "WARN",
    message: level === "unknown" ? `${metric.label}: measurement unavailable for two checks.` : `${metric.label}: sustained ${level === "crit" ? "critical" : "warning"} pressure.`,
    context: { finding, samplingMinutes: 5, confirmationSamples: 2 },
  });
  // No capacity email for CRITICAL; health/digest.ts owns its durable delivery.
  if (level === "crit") return;
  try {
    const alert = await boundedRead(prisma.systemAlert.findUnique({
      where: { fingerprint: computeFingerprint(pointer.source, pointer.code, pointer.entityType, pointer.entityId) },
      select: { id: true, reopenCount: true, resolvedAt: true, severity: true },
    }));
    if (!alert || alert.resolvedAt || alert.severity === "CRITICAL") return;
    await sendCapacityWarning([finding], summarise([finding]), `runtime:${alert.id}:${alert.reopenCount}:${level}`);
  } catch { /* Fail-soft; same incident key is retried next tick. */ }
}
