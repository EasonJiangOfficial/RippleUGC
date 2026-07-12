/**
 * Phase C bug-detection — anomaly-check driver (IO layer).
 *
 * Runs every ~10 min (see worker/index.ts). Reads the AlertRollup history +
 * open anomaly rows, runs the PURE detector (`lib/alerts/anomaly.ts`), then:
 *   - FIRE  → records the anomaly through `recordAlert` (so it inherits dedup /
 *             throttle / redact / digest). Anomalies also inform the owner via
 *             the routine health digest.
 *             Phase D: a NEWLY-opened anomaly ALSO sends a dedicated, LOUDER
 *             `sendAnomalyAlert` email (best-effort; never breaks the cron).
 *             The "newly-opened" gate reads the SystemAlert's pre-existing state
 *             BEFORE recordAlert mutates it — an ongoing anomaly that keeps
 *             re-ticking is NOT re-emailed; only a first-seen / reopened one is.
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
  isSelfGeneratedRollup,
  lastCompletedHourKey,
  type Anomaly,
  type Baseline,
  type OpenAnomalyRef,
  type RollupBucket,
} from "./anomaly";
import {
  sendAnomalyAlert,
  type AnomalyEmailInput,
  type AnomalyKind,
} from "@/lib/email/admin-alerts";
import { SYNTHETIC_PROBE_FINGERPRINT } from "./synthetic-health";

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
    // The synthetic alert-health probe (a self-test tick — context.synthetic ===
    // true) records under one stable (source, code) → one deterministic
    // fingerprint. Flag it so the detector drops it from influx/spike math + the
    // baseline instead of treating the probe as a real INFO signal.
    synthetic: r.fingerprint === SYNTHETIC_PROBE_FINGERPRINT,
  }));

  // ── SPIKE-input exclusion (health-sweep finding 8) ──────────────────────────
  // Snapshot which of THIS window's fingerprints currently carry an open
  // (unresolved) SystemAlert of their own. Fold into every rollup row for that
  // fingerprint (historical AND recent — the per-source baseline reads the
  // SAME rows, so a chronically-open fingerprint must not poison it either).
  // See lib/alerts/anomaly.ts `hasOpenAlert` / `isExcludedFromSpikeInput`.
  const allFingerprints = new Set<string>();
  for (const r of rollups) {
    if (r.fingerprint) allFingerprints.add(r.fingerprint);
  }
  if (allFingerprints.size > 0) {
    const openFpRows = await prisma.systemAlert.findMany({
      where: { fingerprint: { in: [...allFingerprints] }, resolvedAt: null },
      select: { fingerprint: true },
    });
    const openFpSet = new Set(openFpRows.map((r) => r.fingerprint));
    if (openFpSet.size > 0) {
      for (const r of rollups) {
        if (r.fingerprint && openFpSet.has(r.fingerprint)) r.hasOpenAlert = true;
      }
    }
  }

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

  // ── Phase D: prior-state snapshot for the "newly-opened" email gate ─────────
  // Read each fire target's CURRENT SystemAlert state BEFORE recordAlert mutates
  // it. A row already open (resolvedAt == null) is an ONGOING anomaly re-ticking
  // → no email. A missing row (first-seen) or a resolved row about to reopen →
  // a fresh incident → email.
  const fireAnomalies = anomalies.filter((a) => a.action === "fire");
  const priorOpenByFp = new Map<string, boolean>();
  if (fireAnomalies.length > 0) {
    const fps = fireAnomalies.map((a) =>
      computeFingerprint(
        ALERT_SOURCES.INTERNAL_ANOMALY,
        a.code,
        a.entityType,
        a.entityId,
      ),
    );
    const existing = await prisma.systemAlert.findMany({
      where: { fingerprint: { in: fps } },
      select: { fingerprint: true, resolvedAt: true },
    });
    for (const e of existing) {
      priorOpenByFp.set(e.fingerprint, e.resolvedAt === null);
    }
  }

  // Rollup aggregations for the anomaly email sparkline + top-code (built once).
  // Mirror the detector: skip self-generated buckets (source internal/anomaly +
  // synthetic probe ticks) so the email's telemetry matches the fired anomaly's
  // counts instead of double-counting the detector's own output / the probe.
  const globalByBucket = new Map<string, number>();
  const sourceByBucket = new Map<string, number>();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    globalByBucket.set(
      r.hourBucket,
      (globalByBucket.get(r.hourBucket) ?? 0) + r.count,
    );
    const sk = `${r.source}|${r.hourBucket}`;
    sourceByBucket.set(sk, (sourceByBucket.get(sk) ?? 0) + r.count);
  }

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

      // Phase D: a NEWLY-opened anomaly also gets the dedicated LOUD email.
      // Best-effort — a send failure must never break the cron.
      const fp = computeFingerprint(
        ALERT_SOURCES.INTERNAL_ANOMALY,
        a.code,
        a.entityType,
        a.entityId,
      );
      const wasOpen = priorOpenByFp.get(fp) === true;
      if (!wasOpen) {
        try {
          await sendAnomalyAlert(
            toAnomalyEmailInput(
              a,
              lastHour,
              globalByBucket,
              sourceByBucket,
              rollups,
              baseline,
            ),
            lastHour,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(
            `[anomaly] alert email failed (${a.code}:${a.entityId}): ${msg}`,
          );
        }
      }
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

  // ── Auto-resolve stale hour-scoped ANOMALY_INFLUX rows (health-sweep
  // finding 3) ────────────────────────────────────────────────────────────
  // Unlike SPIKE/OUTAGE (persistent per-source entities with real hysteresis
  // in the detector above), INFLUX's entityId IS the completed-hour bucket
  // key ("YYYY-MM-DD-HH"). Once that hour has passed, NO future tick ever
  // re-evaluates the SAME entityId/fingerprint again — detectAnomalies only
  // ever fires/resolves for the CURRENT `lastHour`. Without this sweep a past
  // window's INFLUX alert stays open forever (production measured 13 open
  // rows). Resolve every OPEN influx row whose window isn't the one being
  // evaluated THIS tick; the current lastHour's row (if still open/firing) is
  // untouched here and is instead governed by detectAnomalies' own fire logic
  // above.
  const staleInflux = await prisma.systemAlert.updateMany({
    where: {
      source: ALERT_SOURCES.INTERNAL_ANOMALY,
      code: ALERT_CODES.ANOMALY_INFLUX,
      resolvedAt: null,
      entityId: { not: lastHour },
    },
    data: { resolvedAt: now, resolvedBy: "auto/anomaly-detector-window-closed" },
  });
  resolved += staleInflux.count;

  return { scannedBuckets: rollups.length, fired, resolved };
}

// ─── Phase D: anomaly → email-input mapping (display telemetry only) ─────────

/** Window-start Date for an "YYYY-MM-DD-HH" bucket key. */
function hourWindowStart(bucket: string): Date {
  return new Date(
    `${bucket.slice(0, 10)}T${bucket.slice(11, 13)}:00:00.000Z`,
  );
}

/** The `n` hour-bucket keys ending at (and including) `lastHour`, oldest→newest. */
function bucketKeysEndingAt(lastHour: string, n: number): string[] {
  const start = hourWindowStart(lastHour);
  const keys: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    keys.push(hourBucketKey(new Date(start.getTime() - i * 3_600_000)));
  }
  return keys;
}

/** Dominant code (highest count) in a window, optionally scoped to one source. */
function topCodeInWindow(
  rollups: RollupBucket[],
  hourBucket: string,
  source: string | null,
): string | null {
  const byCode = new Map<string, number>();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    if (r.hourBucket !== hourBucket) continue;
    if (source !== null && r.source !== source) continue;
    if (!r.code) continue;
    byCode.set(r.code, (byCode.get(r.code) ?? 0) + r.count);
  }
  let top: string | null = null;
  let best = -1;
  for (const [code, count] of byCode) {
    if (count > best) {
      best = count;
      top = code;
    }
  }
  return top;
}

/** Distinct sources with a positive count in `hourBucket`. */
function distinctSourcesInHour(
  rollups: RollupBucket[],
  hourBucket: string,
): number {
  const set = new Set<string>();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    if (r.hourBucket === hourBucket && r.count > 0) set.add(r.source);
  }
  return set.size;
}

/**
 * Map a fired `Anomaly` + the rollup aggregations into the email display
 * payload. Carries ONLY source/code/count telemetry — never earnings/PII.
 */
function toAnomalyEmailInput(
  a: Anomaly,
  lastHour: string,
  globalByBucket: Map<string, number>,
  sourceByBucket: Map<string, number>,
  rollups: RollupBucket[],
  baseline: Baseline,
): AnomalyEmailInput {
  const sparkKeys = bucketKeysEndingAt(lastHour, 6);
  const startedAt = hourWindowStart(lastHour);

  if (a.code === ALERT_CODES.ANOMALY_INFLUX) {
    const current = globalByBucket.get(lastHour) ?? 0;
    const base = baseline.globalHourlyMean;
    return {
      code: "ANOMALY_INFLUX",
      severity: a.severity,
      area: "all sources",
      sourceParam: null,
      current,
      baseline: base,
      multiplier: base > 0 ? Math.round(current / base) : null,
      topCode: topCodeInWindow(rollups, lastHour, null),
      areaCount: distinctSourcesInHour(rollups, lastHour),
      startedAt,
      spark: sparkKeys.map((k) => globalByBucket.get(k) ?? 0),
    };
  }

  const source = a.entityId;
  const current = sourceByBucket.get(`${source}|${lastHour}`) ?? 0;
  const base = baseline.perSource[source] ?? 0;
  const isOutage = a.code === ALERT_CODES.ANOMALY_OUTAGE;
  const code: AnomalyKind = isOutage ? "ANOMALY_OUTAGE" : "ANOMALY_SPIKE";
  return {
    code,
    severity: a.severity,
    area: source,
    sourceParam: source,
    current,
    baseline: base,
    multiplier: isOutage || base <= 0 ? null : Math.round(current / base),
    topCode: topCodeInWindow(rollups, lastHour, source),
    startedAt,
    spark: sparkKeys.map((k) => sourceByBucket.get(`${source}|${k}`) ?? 0),
  };
}
