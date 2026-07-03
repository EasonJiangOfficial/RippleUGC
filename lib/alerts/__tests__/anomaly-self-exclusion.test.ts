/**
 * Self-exclusion tests for the PURE anomaly detector (lib/alerts/anomaly.ts).
 *
 * Regression guard for the alerting-noise fix. The detector must NEVER count:
 *   (1) its OWN output — SystemAlerts recorded under source "internal/anomaly"
 *       (INFLUX/SPIKE/OUTAGE) get rolled up and, without exclusion, are
 *       re-detected as fresh influx on the next sweep → a self-referential
 *       feedback loop that raises anomalies ABOUT its own alerts; and
 *   (2) the synthetic alert-health self-test probe tick (bucket.synthetic ===
 *       true, driver-set from the probe row's context.synthetic === true).
 * ...while REAL service signals (a worker's WORKER_STALLED spike, a real
 * sustained CRITICAL outage) must STILL raise exactly as before.
 *
 * Every test below FAILS against the pre-fix detector (which counted all rows).
 */
import { describe, it, expect } from "vitest";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";
import {
  computeBaseline,
  detectAnomalies,
  hourBucketKey,
  isSelfGeneratedRollup,
  lastCompletedHourKey,
  SELF_GENERATED_SOURCES,
  type Baseline,
  type RollupBucket,
} from "../anomaly";

const NOW = new Date("2026-07-02T14:37:00.000Z");
const LAST = lastCompletedHourKey(NOW); // "2026-07-02-13"
const PREV = hourBucketKey(new Date(NOW.getTime() - 2 * 3_600_000)); // "2026-07-02-12"

function bucket(p: Partial<RollupBucket> & { count: number }): RollupBucket {
  return {
    hourBucket: LAST,
    source: "worker/publish-post",
    code: "PUBLISH_FAILED",
    fingerprint: "fp-default",
    ...p,
  };
}

function baseline(overrides: Partial<Baseline> = {}): Baseline {
  return {
    perSource: {},
    globalHourlyMean: 0,
    knownFingerprints: new Set<string>(),
    openAnomalies: [],
    ...overrides,
  };
}

describe("isSelfGeneratedRollup", () => {
  it("flags the detector's own output source (internal/anomaly)", () => {
    expect(isSelfGeneratedRollup({ source: ALERT_SOURCES.INTERNAL_ANOMALY })).toBe(true);
    expect(SELF_GENERATED_SOURCES).toContain(ALERT_SOURCES.INTERNAL_ANOMALY);
  });

  it("flags an explicit synthetic probe tick regardless of source", () => {
    expect(
      isSelfGeneratedRollup({ source: ALERT_SOURCES.INTERNAL_ALERTS, synthetic: true }),
    ).toBe(true);
  });

  it("does NOT flag real worker / cron / API sources", () => {
    expect(isSelfGeneratedRollup({ source: "worker/publish-post" })).toBe(false);
    expect(isSelfGeneratedRollup({ source: "cron/alert-cleanup" })).toBe(false);
    // A non-synthetic internal/alerts row is a REAL signal — never excluded.
    expect(isSelfGeneratedRollup({ source: ALERT_SOURCES.INTERNAL_ALERTS })).toBe(false);
    expect(
      isSelfGeneratedRollup({ source: ALERT_SOURCES.INTERNAL_ALERTS, synthetic: false }),
    ).toBe(false);
  });
});

describe("INFLUX ignores self-generated noise (no feedback loop)", () => {
  it("does NOT fire when only internal/anomaly + synthetic rows push the raw total over threshold", () => {
    const rollups: RollupBucket[] = [
      // Real traffic in the last hour: 8 + 7 = 15 < INFLUX_ABS_MIN (25).
      bucket({ source: "worker/scrape-creator", fingerprint: "r1", count: 8 }),
      bucket({ source: "worker/publish-post", fingerprint: "r2", count: 7 }),
      // The detector's OWN just-recorded influx alert, rolled up (feedback).
      bucket({
        source: ALERT_SOURCES.INTERNAL_ANOMALY,
        code: ALERT_CODES.ANOMALY_INFLUX,
        fingerprint: "self-influx",
        count: 40,
      }),
      // The synthetic alert-health probe tick (occurrenceCount-style surge).
      bucket({
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        code: ALERT_CODES.ALERT_RECORD_DROPPED,
        fingerprint: "probe",
        synthetic: true,
        count: 50,
      }),
    ];
    // Raw total = 105 (≥25 AND ≥3×5) → pre-fix this fires. Post-fix: counts 15.
    const out = detectAnomalies(rollups, baseline({ globalHourlyMean: 5 }), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_INFLUX)).toBeUndefined();
    // And it must NOT raise a SPIKE about its own source or the probe source.
    expect(out.some((a) => a.entityId === ALERT_SOURCES.INTERNAL_ANOMALY)).toBe(false);
    expect(out.some((a) => a.entityId === ALERT_SOURCES.INTERNAL_ALERTS)).toBe(false);
  });

  it("STILL fires on a REAL influx and counts ONLY real sources", () => {
    const rollups: RollupBucket[] = [
      bucket({ source: "worker/scrape-creator", fingerprint: "r1", count: 18 }),
      bucket({ source: "worker/publish-post", fingerprint: "r2", count: 12 }),
      // Self-generated rows that must NOT inflate the counted total.
      bucket({ source: ALERT_SOURCES.INTERNAL_ANOMALY, fingerprint: "self", count: 100 }),
      bucket({
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        fingerprint: "probe",
        synthetic: true,
        count: 100,
      }),
    ];
    const out = detectAnomalies(rollups, baseline({ globalHourlyMean: 5 }), NOW);
    const influx = out.find((a) => a.code === ALERT_CODES.ANOMALY_INFLUX);
    expect(influx).toBeDefined();
    // The reported total is the REAL 30 — not 230.
    expect(influx?.context?.total).toBe(30);
  });
});

describe("real signals still raise alongside self-generated noise", () => {
  it("STILL raises OUTAGE for a real service with a sustained CRITICAL condition — and NOT about internal/anomaly", () => {
    const rollups: RollupBucket[] = [
      // Real service hard-down across two consecutive windows.
      bucket({
        source: "worker/publish-post",
        fingerprint: "crit",
        severity: "CRITICAL",
        hourBucket: PREV,
        count: 3,
      }),
      bucket({
        source: "worker/publish-post",
        fingerprint: "crit",
        severity: "CRITICAL",
        hourBucket: LAST,
        count: 4,
      }),
      // The detector's own OUTAGE alert rolled up as CRITICAL across both
      // windows — pre-fix this becomes a SECOND (feedback) outage about
      // "internal/anomaly"; post-fix it is ignored entirely.
      bucket({
        source: ALERT_SOURCES.INTERNAL_ANOMALY,
        code: ALERT_CODES.ANOMALY_OUTAGE,
        fingerprint: "self-crit",
        severity: "CRITICAL",
        hourBucket: PREV,
        count: 9,
      }),
      bucket({
        source: ALERT_SOURCES.INTERNAL_ANOMALY,
        code: ALERT_CODES.ANOMALY_OUTAGE,
        fingerprint: "self-crit",
        severity: "CRITICAL",
        hourBucket: LAST,
        count: 9,
      }),
    ];
    const out = detectAnomalies(rollups, baseline(), NOW);
    const outages = out.filter((a) => a.code === ALERT_CODES.ANOMALY_OUTAGE);
    expect(outages).toHaveLength(1);
    expect(outages[0].entityId).toBe("worker/publish-post");
    expect(outages.some((a) => a.entityId === ALERT_SOURCES.INTERNAL_ANOMALY)).toBe(false);
  });

  it("STILL raises a SPIKE for a real WORKER_STALLED surge while ignoring a huge synthetic probe", () => {
    const rollups: RollupBucket[] = [
      bucket({
        source: "cron/alert-cleanup",
        code: ALERT_CODES.WORKER_STALLED,
        fingerprint: "stall",
        count: 15,
      }),
      bucket({
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        code: ALERT_CODES.ALERT_RECORD_DROPPED,
        fingerprint: "probe",
        synthetic: true,
        count: 500,
      }),
    ];
    const out = detectAnomalies(
      rollups,
      baseline({ perSource: { "cron/alert-cleanup": 2 } }),
      NOW,
    );
    const spike = out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE);
    expect(spike).toBeDefined();
    expect(spike?.entityId).toBe("cron/alert-cleanup");
    // The 500-count probe never becomes its own spike, and never inflates the
    // real spike's reported count.
    expect(out.some((a) => a.entityId === ALERT_SOURCES.INTERNAL_ALERTS)).toBe(false);
    expect(spike?.context?.lastHourCount).toBe(15);
  });
});

describe("computeBaseline excludes self-generated buckets", () => {
  it("keeps the global hourly mean free of self-generated counts", () => {
    const rollups: RollupBucket[] = [];
    const lastStart = new Date("2026-07-02T13:00:00.000Z");
    for (let h = 0; h < 24; h++) {
      const hb = hourBucketKey(new Date(lastStart.getTime() - h * 3_600_000));
      rollups.push(bucket({ hourBucket: hb, source: "worker/publish-post", fingerprint: `real${h}`, count: 10 }));
      // Heavy self-generated noise in every bucket — must NOT lift the mean.
      rollups.push(
        bucket({ hourBucket: hb, source: ALERT_SOURCES.INTERNAL_ANOMALY, fingerprint: `self${h}`, count: 100 }),
      );
      rollups.push(
        bucket({ hourBucket: hb, source: ALERT_SOURCES.INTERNAL_ALERTS, fingerprint: "probe", synthetic: true, count: 100 }),
      );
    }
    const b = computeBaseline(rollups, NOW);
    // 240 real occurrences / 24 = 10 (NOT (240 + 2400 + 2400) / 24 = 210).
    expect(b.globalHourlyMean).toBe(10);
  });

  it("does NOT add self-generated fingerprints to the known set, nor their sources to perSource", () => {
    const rollups: RollupBucket[] = [
      bucket({ hourBucket: PREV, source: ALERT_SOURCES.INTERNAL_ANOMALY, fingerprint: "self-old", count: 5 }),
      bucket({ hourBucket: PREV, source: ALERT_SOURCES.INTERNAL_ALERTS, fingerprint: "probe-old", synthetic: true, count: 5 }),
      bucket({ hourBucket: PREV, source: "worker/publish-post", fingerprint: "real-old", count: 5 }),
    ];
    const b = computeBaseline(rollups, NOW);
    expect(b.knownFingerprints.has("real-old")).toBe(true);
    expect(b.knownFingerprints.has("self-old")).toBe(false);
    expect(b.knownFingerprints.has("probe-old")).toBe(false);
    // Self-generated sources never enter the per-source baseline map either.
    expect(Object.keys(b.perSource)).not.toContain(ALERT_SOURCES.INTERNAL_ANOMALY);
    expect(b.perSource[ALERT_SOURCES.INTERNAL_ALERTS]).toBeUndefined();
    expect(b.perSource["worker/publish-post"]).toBeDefined();
  });
});
