/**
 * Phase C bug-detection — PURE anomaly detector.
 *
 * `detectAnomalies(rollups, baseline, now)` is a pure function over AlertRollup
 * snapshots + a precomputed baseline. It emits `Anomaly[]` describing what to
 * FIRE (record a new SystemAlert) or RESOLVE (auto-clear an open anomaly). It
 * touches NO IO — the driver (`lib/alerts/anomaly-check.ts`) fetches the
 * rollups, calls `computeBaseline` + `detectAnomalies`, then translates the
 * result into `recordAlert` / resolve writes. Keeping the logic pure makes the
 * thresholds + hysteresis fully unit-testable without a database or the crons.
 *
 * Signals (see registry ALERT_CODES for the recorded codes):
 *   - INFLUX (global, ERROR): total occurrences across ALL sources in the last
 *     COMPLETED hour ≥ INFLUX_MULTIPLIER× the trailing-24h hourly mean AND
 *     ≥ INFLUX_ABS_MIN absolute. One alert per hour window.
 *   - SPIKE (per source, ERROR): a source's last-hour count ≥ SPIKE_MULTIPLIER×
 *     its own baseline AND ≥ SPIKE_ABS_MIN, OR a brand-new (never-seen) ERROR
 *     fingerprint repeating ≥ NEW_FINGERPRINT_MIN×. One alert per source.
 *   - OUTAGE (per source, CRITICAL): a hard-down (CRITICAL-severity) fingerprint
 *     for a source sustained with count>0 across ≥2 consecutive hour windows.
 *     CRITICAL → the existing health digest pages the owner immediately.
 *
 * Hysteresis: an open SPIKE/OUTAGE auto-resolves when its source's rate falls
 * back to ≤ RESOLVE_MULTIPLIER× baseline (SPIKE) / no CRITICAL in the last
 * window (OUTAGE). Fire at ≥3×, clear at ≤1.5× — the dead band prevents flapping.
 *
 * Self-exclusion: rollup buckets the detector ITSELF produced (source
 * "internal/anomaly") and explicit synthetic self-test probe ticks are dropped
 * from ALL counting + baseline math (see `isSelfGeneratedRollup`). Without this
 * the detector re-detects its own INFLUX/SPIKE/OUTAGE output on the next sweep
 * (a self-referential feedback loop) and the alert-health probe inflates the
 * influx counts. Real service signals (WORKER_STALLED heartbeats, real outages)
 * are NOT self-generated and always count.
 */
import type { AlertCode, AlertSeverity } from "./registry";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";

// ── Thresholds (exported so tests assert against the exact constants) ────────
export const INFLUX_MULTIPLIER = 3;
export const INFLUX_ABS_MIN = 25;
export const SPIKE_MULTIPLIER = 3;
export const SPIKE_ABS_MIN = 10;
export const NEW_FINGERPRINT_MIN = 5;
/** Clear threshold — hysteresis lower bound (fire at 3×, clear at ≤1.5×). */
export const RESOLVE_MULTIPLIER = 1.5;
/** How many prior days feed the same-hour median baseline. */
export const BASELINE_DAYS = 7;

/**
 * A single AlertRollup row projected for the detector. `severity` +
 * `isCritical` are driver-populated (joined from SystemAlert) for the recent
 * windows only; older history rows carry counts alone.
 */
export interface RollupBucket {
  hourBucket: string; // "YYYY-MM-DD-HH" UTC
  source: string;
  code: string | null;
  fingerprint: string | null;
  count: number;
  /** Severity of the underlying SystemAlert (recent windows only). */
  severity?: AlertSeverity;
  /**
   * Driver-set marker: this bucket is the synthetic alert-health probe tick
   * (its underlying SystemAlert carries `context.synthetic === true`). Excluded
   * from all counting/baseline math — see `isSelfGeneratedRollup`.
   */
  synthetic?: boolean;
  /**
   * Driver-set marker: this bucket's fingerprint currently has an OPEN
   * (unresolved) SystemAlert of its OWN — i.e. it is already a known, tracked
   * condition (health-sweep finding 8: a chronic "drive-watch" re-alert storm
   * fed the SPIKE detector's per-source input, firing a REDUNDANT
   * ANOMALY_SPIKE about a rate the operator can already see via that
   * fingerprint's own alert row). Excluded from the per-source SPIKE index
   * (`sourceByBucket`/`sources` in `indexRollups`) — see
   * `isExcludedFromSpikeInput`. Global INFLUX counting is UNAFFECTED (that
   * hygiene fix is separate — auto-resolve, not exclusion; see
   * anomaly-check.ts). The brand-new-fingerprint SPIKE arm also ignores this
   * flag on purpose: a fingerprint's own originating alert is typically
   * created in the SAME tick its first occurrence appears, so excluding
   * `hasOpenAlert` there would wrongly hide genuinely new anomalies on their
   * very first tick.
   */
  hasOpenAlert?: boolean;
}

/** An open anomaly SystemAlert the detector may decide to auto-resolve. */
export interface OpenAnomalyRef {
  code: AlertCode;
  /** entityId of the open anomaly (source name for SPIKE/OUTAGE). */
  entityId: string;
}

export interface Baseline {
  /** Per-source expected last-hour count (same-hour median, fallback 24h mean). */
  perSource: Record<string, number>;
  /** Trailing-24h global hourly mean across all sources. */
  globalHourlyMean: number;
  /** Fingerprints seen in ANY bucket strictly before the last completed hour. */
  knownFingerprints: Set<string>;
  /** Currently-open anomaly alerts (for hysteresis auto-resolve). */
  openAnomalies: OpenAnomalyRef[];
}

export interface Anomaly {
  action: "fire" | "resolve";
  severity: AlertSeverity;
  code: AlertCode;
  entityType: "window" | "source";
  entityId: string;
  message: string;
  context?: Record<string, unknown>;
}

// ── Time helpers ─────────────────────────────────────────────────────────────

/** UTC hour bucket key "YYYY-MM-DD-HH" — lexicographically sortable, matches
 *  how `runAlertRollup` writes AlertRollup.hourBucket. */
export function hourBucketKey(date: Date): string {
  const iso = date.toISOString(); // 2026-07-02T14:32:10.000Z
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}`; // 2026-07-02-14
}

function addHours(date: Date, n: number): Date {
  return new Date(date.getTime() + n * 3_600_000);
}

/** The last COMPLETED hour bucket relative to `now` (the current hour is still
 *  filling, so we analyse the one before it). */
export function lastCompletedHourKey(now: Date): string {
  return hourBucketKey(addHours(now, -1));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

// ── Indexing ─────────────────────────────────────────────────────────────────

/**
 * Sources the anomaly detector emits its OWN output under. Rollup buckets from
 * these are EXCLUDED from all counting + baseline math so the detector never
 * raises anomalies ABOUT its own alerts (a self-referential feedback loop where
 * an INFLUX/SPIKE/OUTAGE alert gets rolled up and re-detected as fresh influx on
 * the next sweep). Only the detector's OWN source belongs here — real
 * worker/cron/API/provider sources are genuine signals and must keep counting.
 */
export const SELF_GENERATED_SOURCES: readonly string[] = [
  ALERT_SOURCES.INTERNAL_ANOMALY,
];

/**
 * True when a rollup bucket is self-generated noise the detector must ignore:
 *   - its own anomaly output (source ∈ SELF_GENERATED_SOURCES), or
 *   - an explicit synthetic self-test probe tick (`synthetic === true`, set by
 *     the driver from the probe row's `context.synthetic === true` marker).
 * PURE — used to skip these buckets in indexing, baseline and detection.
 */
export function isSelfGeneratedRollup(b: {
  source: string;
  synthetic?: boolean;
}): boolean {
  if (b.synthetic === true) return true;
  return SELF_GENERATED_SOURCES.includes(b.source);
}

/**
 * True when a rollup bucket's fingerprint already has an OPEN alert of its
 * OWN and must be excluded from the per-source SPIKE index (health-sweep
 * finding 8 — see the `hasOpenAlert` doc on `RollupBucket` for the full
 * rationale). PURE — driver (anomaly-check.ts) sets the flag from a current
 * SystemAlert.resolvedAt snapshot.
 */
export function isExcludedFromSpikeInput(b: { hasOpenAlert?: boolean }): boolean {
  return b.hasOpenAlert === true;
}

interface RollupIndex {
  /** bucket → total count across all sources. */
  globalByBucket: Map<string, number>;
  /**
   * `${source}|${bucket}` → total count for that source in that bucket,
   * EXCLUDING buckets whose fingerprint already has an open alert (see
   * `isExcludedFromSpikeInput`). This map feeds ONLY the per-source SPIKE
   * math (rate threshold + its own baseline) — global INFLUX counting reads
   * `globalByBucket` instead, which is unaffected by this exclusion.
   */
  sourceByBucket: Map<string, number>;
  /** Sources with at least one NON-excluded bucket — i.e. sources with some
   *  genuinely-new-or-untracked signal for SPIKE to evaluate. */
  sources: Set<string>;
}

function indexRollups(rollups: RollupBucket[]): RollupIndex {
  const globalByBucket = new Map<string, number>();
  const sourceByBucket = new Map<string, number>();
  const sources = new Set<string>();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    const c = Number.isFinite(r.count) ? r.count : 0;
    globalByBucket.set(r.hourBucket, (globalByBucket.get(r.hourBucket) ?? 0) + c);
    // SPIKE-input exclusion (health-sweep finding 8): a fingerprint that
    // ALREADY has its own open alert is a known, already-tracked condition —
    // counting it here would let SPIKE re-alert on the SAME incident forever
    // (measured: 136 fires, baseline 0.0, for a chronic "drive-watch" storm).
    // Scoped to sourceByBucket/sources only — globalByBucket (INFLUX) is
    // untouched.
    if (isExcludedFromSpikeInput(r)) continue;
    const sk = `${r.source}|${r.hourBucket}`;
    sourceByBucket.set(sk, (sourceByBucket.get(sk) ?? 0) + c);
    sources.add(r.source);
  }
  return { globalByBucket, sourceByBucket, sources };
}

// ── Baseline ─────────────────────────────────────────────────────────────────

/**
 * Compute per-source + global baselines from the rollup history. PURE.
 *
 * - perSource[s]: median of s's total count in the SAME hour-of-day over the
 *   prior BASELINE_DAYS days. Falls back to s's trailing-24h hourly mean when
 *   there are fewer than 2 same-hour data points (cold history).
 * - globalHourlyMean: total occurrences in the trailing 24 completed hours / 24.
 * - knownFingerprints: fingerprints appearing in any bucket strictly BEFORE the
 *   last completed hour (used to detect brand-new fingerprints).
 */
export function computeBaseline(
  rollups: RollupBucket[],
  now: Date,
  openAnomalies: OpenAnomalyRef[] = [],
): Baseline {
  const idx = indexRollups(rollups);
  const lastHour = lastCompletedHourKey(now);
  const lastHourStart = new Date(`${lastHour.slice(0, 10)}T${lastHour.slice(11, 13)}:00:00.000Z`);

  // Trailing-24h global mean: 24 completed hours ending at lastHour inclusive.
  let global24 = 0;
  for (let h = 0; h < 24; h++) {
    const key = hourBucketKey(addHours(lastHourStart, -h));
    global24 += idx.globalByBucket.get(key) ?? 0;
  }
  const globalHourlyMean = global24 / 24;

  const perSource: Record<string, number> = {};
  for (const source of idx.sources) {
    // Same hour-of-day over the prior BASELINE_DAYS days.
    const sameHourSamples: number[] = [];
    for (let d = 1; d <= BASELINE_DAYS; d++) {
      const key = hourBucketKey(addHours(lastHourStart, -24 * d));
      sameHourSamples.push(idx.sourceByBucket.get(`${source}|${key}`) ?? 0);
    }
    const nonZeroSamples = sameHourSamples.filter((v) => v > 0);
    if (nonZeroSamples.length >= 2) {
      perSource[source] = median(sameHourSamples);
    } else {
      // Cold history fallback: source's trailing-24h hourly mean.
      let sum24 = 0;
      for (let h = 0; h < 24; h++) {
        const key = hourBucketKey(addHours(lastHourStart, -h));
        sum24 += idx.sourceByBucket.get(`${source}|${key}`) ?? 0;
      }
      perSource[source] = sum24 / 24;
    }
  }

  const knownFingerprints = new Set<string>();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    if (r.fingerprint && r.hourBucket < lastHour) knownFingerprints.add(r.fingerprint);
  }

  return { perSource, globalHourlyMean, knownFingerprints, openAnomalies };
}

// ── Detector ─────────────────────────────────────────────────────────────────

/**
 * Detect anomalies from the rollup snapshot + baseline. PURE — returns the
 * fire/resolve intents; the driver performs the writes.
 */
export function detectAnomalies(
  rollups: RollupBucket[],
  baseline: Baseline,
  now: Date,
): Anomaly[] {
  const idx = indexRollups(rollups);
  const lastHour = lastCompletedHourKey(now);
  const prevHour = hourBucketKey(addHours(now, -2));
  const out: Anomaly[] = [];

  // ── INFLUX (global) ────────────────────────────────────────────────────────
  const totalLastHour = idx.globalByBucket.get(lastHour) ?? 0;
  const influxThreshold = INFLUX_MULTIPLIER * baseline.globalHourlyMean;
  if (totalLastHour >= INFLUX_ABS_MIN && totalLastHour >= influxThreshold) {
    out.push({
      action: "fire",
      severity: "ERROR",
      code: ALERT_CODES.ANOMALY_INFLUX,
      entityType: "window",
      entityId: lastHour,
      message: `Alert influx: ${totalLastHour} occurrences across all sources in ${lastHour} (≥${INFLUX_MULTIPLIER}× the 24h hourly mean of ${baseline.globalHourlyMean.toFixed(1)})`,
      context: {
        hourBucket: lastHour,
        total: totalLastHour,
        hourlyMean24h: Number(baseline.globalHourlyMean.toFixed(2)),
        multiplier: INFLUX_MULTIPLIER,
      },
    });
  }

  // ── SPIKE (per source) ─────────────────────────────────────────────────────
  const firedSpikeSources = new Set<string>();

  // Brand-new ERROR fingerprints repeating ≥ NEW_FINGERPRINT_MIN× in lastHour.
  const newErrorSpikeSources = new Set<string>();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    if (
      r.hourBucket === lastHour &&
      r.severity === "ERROR" &&
      r.fingerprint &&
      !baseline.knownFingerprints.has(r.fingerprint) &&
      r.count >= NEW_FINGERPRINT_MIN
    ) {
      newErrorSpikeSources.add(r.source);
    }
  }

  // Iterate the UNION of (non-excluded) sources + new-fingerprint sources:
  // the new-fingerprint arm intentionally ignores `hasOpenAlert` (see the
  // field doc), so a source whose ONLY rollup this hour is that brand-new,
  // already-open-by-construction fingerprint must still be visited here even
  // though `indexRollups` dropped it from `idx.sources`.
  const spikeCandidateSources = new Set([...idx.sources, ...newErrorSpikeSources]);
  for (const source of spikeCandidateSources) {
    const lastCount = idx.sourceByBucket.get(`${source}|${lastHour}`) ?? 0;
    const base = baseline.perSource[source] ?? 0;
    const spikeThreshold = SPIKE_MULTIPLIER * base;
    const rateSpike = lastCount >= SPIKE_ABS_MIN && lastCount >= spikeThreshold;
    const newFpSpike = newErrorSpikeSources.has(source);
    if (rateSpike || newFpSpike) {
      firedSpikeSources.add(source);
      out.push({
        action: "fire",
        severity: "ERROR",
        code: ALERT_CODES.ANOMALY_SPIKE,
        entityType: "source",
        entityId: source,
        message: newFpSpike && !rateSpike
          ? `Spike: new error signature for "${source}" repeated ≥${NEW_FINGERPRINT_MIN}× in ${lastHour}`
          : `Spike: "${source}" logged ${lastCount} alerts in ${lastHour} (≥${SPIKE_MULTIPLIER}× baseline ${base.toFixed(1)})`,
        context: {
          source,
          hourBucket: lastHour,
          lastHourCount: lastCount,
          baseline: Number(base.toFixed(2)),
          reason: newFpSpike && !rateSpike ? "new-error-fingerprint" : "rate",
        },
      });
    }
  }

  // ── OUTAGE (per source) — CRITICAL fingerprint sustained across 2 windows ───
  const firedOutageSources = new Set<string>();
  // fingerprint → { lastHourCount, prevHourCount, source }
  const criticalFp = new Map<
    string,
    { source: string; last: number; prev: number }
  >();
  for (const r of rollups) {
    if (isSelfGeneratedRollup(r)) continue;
    if (r.severity !== "CRITICAL" || !r.fingerprint) continue;
    if (r.hourBucket !== lastHour && r.hourBucket !== prevHour) continue;
    const entry = criticalFp.get(r.fingerprint) ?? {
      source: r.source,
      last: 0,
      prev: 0,
    };
    if (r.hourBucket === lastHour) entry.last += r.count;
    else entry.prev += r.count;
    criticalFp.set(r.fingerprint, entry);
  }
  for (const { source, last, prev } of criticalFp.values()) {
    if (last > 0 && prev > 0 && !firedOutageSources.has(source)) {
      firedOutageSources.add(source);
      out.push({
        action: "fire",
        severity: "CRITICAL",
        code: ALERT_CODES.ANOMALY_OUTAGE,
        entityType: "source",
        entityId: source,
        message: `Outage: "${source}" has a hard-down (CRITICAL) condition sustained across 2 consecutive hours (${prevHour} → ${lastHour})`,
        context: {
          source,
          windows: [prevHour, lastHour],
          lastHourCount: last,
          prevHourCount: prev,
        },
      });
    }
  }

  // ── Auto-resolve (hysteresis) ───────────────────────────────────────────────
  for (const open of baseline.openAnomalies) {
    if (open.code === ALERT_CODES.ANOMALY_SPIKE) {
      const source = open.entityId;
      if (firedSpikeSources.has(source)) continue; // still firing — keep open
      const lastCount = idx.sourceByBucket.get(`${source}|${lastHour}`) ?? 0;
      const base = baseline.perSource[source] ?? 0;
      if (lastCount <= RESOLVE_MULTIPLIER * base) {
        out.push({
          action: "resolve",
          severity: "ERROR",
          code: ALERT_CODES.ANOMALY_SPIKE,
          entityType: "source",
          entityId: source,
          message: `Spike for "${source}" cleared — ${lastCount} alerts in ${lastHour} (≤${RESOLVE_MULTIPLIER}× baseline ${base.toFixed(1)})`,
        });
      }
    } else if (open.code === ALERT_CODES.ANOMALY_OUTAGE) {
      const source = open.entityId;
      if (firedOutageSources.has(source)) continue; // still down — keep open
      // Recovered when the last completed window has no CRITICAL count for it.
      let stillCritical = false;
      for (const r of rollups) {
        if (isSelfGeneratedRollup(r)) continue;
        if (
          r.source === source &&
          r.hourBucket === lastHour &&
          r.severity === "CRITICAL" &&
          r.count > 0
        ) {
          stillCritical = true;
          break;
        }
      }
      if (!stillCritical) {
        out.push({
          action: "resolve",
          severity: "CRITICAL",
          code: ALERT_CODES.ANOMALY_OUTAGE,
          entityType: "source",
          entityId: source,
          message: `Outage for "${source}" cleared — no CRITICAL condition in ${lastHour}`,
        });
      }
    }
  }

  return out;
}
