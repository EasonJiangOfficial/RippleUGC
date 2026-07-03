/**
 * Phase C bug-detection — anomaly-check driver (IO layer).
 *
 * Runs every ~10 min (see worker/index.ts). Reads the AlertRollup history +
 * open anomaly rows, runs the PURE detector (`lib/alerts/anomaly.ts`), then:
 *   - FIRE  → records the anomaly through `recordAlert` (so it inherits dedup /
 *             throttle / redact / digest). ERROR/CRITICAL anomalies email the
 *             owner via the EXISTING health digest — no bespoke email here.
 *   - RESOLVE → clears the open anomaly SystemAlert (resolvedAt) so it can
 *             re-open later (hysteresis).
 *
 * All detection thresholds + hysteresis live in the pure detector and are unit
 * tested there; this file is the thin, un-pure glue.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert, computeFingerprint } from "./record";
import { ALERT_CODES, ALERT_SOURCES, type AlertCode, type AlertSeverity } from "./registry";
import {
  computeBaseline,
  detectAnomalies,
  hourBucketKey,
  lastCompletedHourKey,
  type OpenAnomalyRef,
  type RollupBucket,
} from "./anomaly";

/** Baseline needs the same hour over the prior 7 days → fetch an 8-day window. */
export const ANOMALY_HISTORY_MS = 8 * 24 * 60 * 60 * 1000;

export interface AnomalyCheckResult {
  scannedBuckets: number;
  fired: number;
  resolved: number;
}

export async function runAnomalyCheck(
  now: Date = new Date(),
): Promise<AnomalyCheckResult> {
  const startKey = hourBucketKey(new Date(now.getTime() - ANOMALY_HISTORY_MS));
  const lastHour = lastCompletedHourKey(now);
  const prevHour = hourBucketKey(new Date(now.getTime() - 2 * 3_600_000));

  // hourBucket is a lexicographically-sortable "YYYY-MM-DD-HH" string.
  const rows = await prisma.alertRollup.findMany({
    where: { hourBucket: { gte: startKey } },
    select: {
      hourBucket: true,
      source: true,
      code: true,
      fingerprint: true,
      count: true,
    },
  });

  const rollups: RollupBucket[] = rows.map((r) => ({
    hourBucket: r.hourBucket,
    source: r.source,
    code: r.code,
    fingerprint: r.fingerprint,
    count: r.count,
  }));

  // Attach severity for the two recent windows (needed for SPIKE new-error +
  // OUTAGE CRITICAL checks) by joining the underlying SystemAlert severities.
  const recentFps = new Set<string>();
  for (const r of rollups) {
    if ((r.hourBucket === lastHour || r.hourBucket === prevHour) && r.fingerprint) {
      recentFps.add(r.fingerprint);
    }
  }
  if (recentFps.size > 0) {
    const alerts = await prisma.systemAlert.findMany({
      where: { fingerprint: { in: [...recentFps] } },
      select: { fingerprint: true, severity: true },
    });
    const sevByFp = new Map<string, AlertSeverity>();
    for (const a of alerts) sevByFp.set(a.fingerprint, a.severity as AlertSeverity);
    for (const r of rollups) {
      if ((r.hourBucket === lastHour || r.hourBucket === prevHour) && r.fingerprint) {
        r.severity = sevByFp.get(r.fingerprint);
      }
    }
  }

  // Open anomalies (SPIKE/OUTAGE) for hysteresis auto-resolve.
  const openRows = await prisma.systemAlert.findMany({
    where: {
      source: ALERT_SOURCES.INTERNAL_ANOMALY,
      code: { in: [ALERT_CODES.ANOMALY_SPIKE, ALERT_CODES.ANOMALY_OUTAGE] },
      resolvedAt: null,
    },
    select: { code: true, entityId: true },
  });
  const openAnomalies: OpenAnomalyRef[] = openRows
    .filter((r): r is { code: string; entityId: string } => !!r.entityId)
    .map((r) => ({ code: r.code as AlertCode, entityId: r.entityId }));

  const baseline = computeBaseline(rollups, now, openAnomalies);
  const anomalies = detectAnomalies(rollups, baseline, now);

  let fired = 0;
  let resolved = 0;

  for (const a of anomalies) {
    if (a.action === "fire") {
      await recordAlert({
        severity: a.severity,
        source: ALERT_SOURCES.INTERNAL_ANOMALY,
        code: a.code,
        message: a.message,
        context: a.context,
        entityType: a.entityType,
        entityId: a.entityId,
      });
      fired++;
    } else {
      // Resolve the exact open anomaly row (matched by its dedup fingerprint).
      const fingerprint = computeFingerprint(
        ALERT_SOURCES.INTERNAL_ANOMALY,
        a.code,
        a.entityType,
        a.entityId,
      );
      const res = await prisma.systemAlert.updateMany({
        where: { fingerprint, resolvedAt: null },
        data: { resolvedAt: now, resolvedBy: "auto/anomaly-detector" },
      });
      resolved += res.count;
    }
  }

  return { scannedBuckets: rollups.length, fired, resolved };
}
