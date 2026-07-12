/**
 * Spike-input exclusion tests for the PURE anomaly detector (lib/alerts/anomaly.ts).
 *
 * health-sweep finding 8 regression guard: a chronic "drive-watch" re-alert
 * storm — a fingerprint that ALREADY has its own open SystemAlert — fed the
 * SPIKE detector's per-source input, firing ANOMALY_SPIKE 136× (baseline 0.0)
 * about a condition the operator already sees via that fingerprint's own row.
 *
 * `hasOpenAlert` (driver-set on RollupBucket, see anomaly-check.ts) marks a
 * bucket whose fingerprint currently carries an open alert. `indexRollups`
 * excludes those buckets from `sourceByBucket`/`sources` — the per-source
 * SPIKE index — while leaving `globalByBucket` (INFLUX) untouched.
 *
 * Two things must BOTH hold, or the fix is wrong in a different direction:
 *   (1) a source whose ENTIRE last-hour volume comes from an already-open
 *       fingerprint must NOT spike (the noise this fixes), and an existing
 *       open SPIKE for that source must auto-resolve once its input clears.
 *   (2) a genuinely NEW fingerprint (never seen before, not yet open) must
 *       STILL trip the new-fingerprint spike arm — hasOpenAlert exclusion
 *       does not apply there (see the field doc for why).
 */
import { describe, it, expect } from "vitest";
import { ALERT_CODES } from "../registry";
import {
  computeBaseline,
  detectAnomalies,
  hourBucketKey,
  isExcludedFromSpikeInput,
  lastCompletedHourKey,
  type Baseline,
  type RollupBucket,
} from "../anomaly";

const NOW = new Date("2026-07-02T14:37:00.000Z");
const LAST = lastCompletedHourKey(NOW); // "2026-07-02-13"
const PREV = hourBucketKey(new Date(NOW.getTime() - 2 * 3_600_000));

function bucket(p: Partial<RollupBucket> & { count: number }): RollupBucket {
  return {
    hourBucket: LAST,
    source: "worker/drive-watch",
    code: "DRIVE_WATCH_STALLED",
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

describe("isExcludedFromSpikeInput", () => {
  it("flags a bucket whose fingerprint has an open alert", () => {
    expect(isExcludedFromSpikeInput({ hasOpenAlert: true })).toBe(true);
  });
  it("does NOT flag a bucket with hasOpenAlert false or unset", () => {
    expect(isExcludedFromSpikeInput({ hasOpenAlert: false })).toBe(false);
    expect(isExcludedFromSpikeInput({})).toBe(false);
  });
});

describe("SPIKE ignores already-open-alert noise (health-sweep finding 8)", () => {
  it("does NOT fire SPIKE for a source whose entire last-hour volume is an already-open fingerprint", () => {
    const rollups: RollupBucket[] = [
      bucket({ fingerprint: "chronic-storm", count: 200, hasOpenAlert: true }),
    ];
    // Baseline is 0 (as measured in production) — pre-fix this fires every
    // tick since 200 >= SPIKE_ABS_MIN and >= 3×0.
    const out = detectAnomalies(rollups, baseline({ perSource: { "worker/drive-watch": 0 } }), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE)).toBeUndefined();
  });

  it("an EXISTING open SPIKE for that source auto-resolves once its only input is excluded", () => {
    const rollups: RollupBucket[] = [
      bucket({ fingerprint: "chronic-storm", count: 200, hasOpenAlert: true }),
    ];
    const out = detectAnomalies(
      rollups,
      baseline({
        perSource: { "worker/drive-watch": 0 },
        openAnomalies: [{ code: ALERT_CODES.ANOMALY_SPIKE, entityId: "worker/drive-watch" }],
      }),
      NOW,
    );
    const resolved = out.find(
      (a) => a.code === ALERT_CODES.ANOMALY_SPIKE && a.action === "resolve",
    );
    expect(resolved).toBeDefined();
    expect(resolved?.entityId).toBe("worker/drive-watch");
  });

  it("a MIXED source — some already-open, some genuinely new volume — still spikes on the NEW portion only", () => {
    const rollups: RollupBucket[] = [
      bucket({ fingerprint: "chronic-storm", count: 500, hasOpenAlert: true }),
      bucket({ fingerprint: "new-issue", count: 15, hasOpenAlert: false }),
    ];
    const out = detectAnomalies(rollups, baseline({ perSource: { "worker/drive-watch": 2 } }), NOW);
    const spike = out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE);
    expect(spike).toBeDefined();
    // The reported count reflects ONLY the non-excluded 15, not 515.
    expect(spike?.context?.lastHourCount).toBe(15);
  });

  it("computeBaseline's per-source median also excludes open-alert history (a chronic incident cannot poison its own future baseline)", () => {
    const rollups: RollupBucket[] = [];
    const lastStart = new Date("2026-07-02T13:00:00.000Z");
    for (let d = 1; d <= 7; d++) {
      const hb = hourBucketKey(new Date(lastStart.getTime() - 24 * d * 3_600_000));
      rollups.push(
        bucket({ hourBucket: hb, fingerprint: "chronic-storm", count: 300, hasOpenAlert: true }),
      );
    }
    const b = computeBaseline(rollups, NOW);
    // Every historical sample for this source came from the excluded
    // fingerprint, so the source never enters perSource at all.
    expect(b.perSource["worker/drive-watch"]).toBeUndefined();
  });

  it("STILL fires the brand-new-fingerprint SPIKE arm even though the fresh alert row is ALSO open by the time this tick evaluates it", () => {
    // A genuinely first-ever ERROR fingerprint, repeating >=5x in lastHour.
    // Its own originating code likely already called recordAlert (creating
    // the open row) by the time this tick runs — hasOpenAlert=true here is
    // realistic, not a test artifact. The new-fingerprint arm must NOT read
    // hasOpenAlert at all.
    const rollups: RollupBucket[] = [
      bucket({
        source: "worker/publish-post",
        fingerprint: "brand-new-error",
        severity: "ERROR",
        count: 6,
        hasOpenAlert: true,
      }),
    ];
    const out = detectAnomalies(
      rollups,
      baseline({
        perSource: { "worker/publish-post": 0 },
        knownFingerprints: new Set(), // never seen before → genuinely new
      }),
      NOW,
    );
    const spike = out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE);
    expect(spike).toBeDefined();
    expect(spike?.context?.reason).toBe("new-error-fingerprint");
  });

  it("global INFLUX counting is UNAFFECTED by the spike exclusion — an already-open fingerprint's volume still counts toward the global total", () => {
    const rollups: RollupBucket[] = [
      bucket({ fingerprint: "chronic-storm", count: 30, hasOpenAlert: true }),
    ];
    const out = detectAnomalies(rollups, baseline({ globalHourlyMean: 5 }), NOW);
    const influx = out.find((a) => a.code === ALERT_CODES.ANOMALY_INFLUX);
    expect(influx).toBeDefined();
    expect(influx?.context?.total).toBe(30);
  });

  it("OUTAGE detection is unaffected by hasOpenAlert (out of this fix's scope) — a sustained CRITICAL condition still raises regardless of the flag", () => {
    const rollups: RollupBucket[] = [
      bucket({
        source: "worker/publish-post",
        fingerprint: "crit",
        severity: "CRITICAL",
        hourBucket: PREV,
        count: 3,
        hasOpenAlert: true,
      }),
      bucket({
        source: "worker/publish-post",
        fingerprint: "crit",
        severity: "CRITICAL",
        hourBucket: LAST,
        count: 4,
        hasOpenAlert: true,
      }),
    ];
    const out = detectAnomalies(rollups, baseline(), NOW);
    const outage = out.find((a) => a.code === ALERT_CODES.ANOMALY_OUTAGE);
    expect(outage).toBeDefined();
    expect(outage?.entityId).toBe("worker/publish-post");
  });
});
