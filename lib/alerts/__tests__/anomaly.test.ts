/**
 * Unit tests for the PURE anomaly detector (lib/alerts/anomaly.ts).
 *
 * Covers the three signals (INFLUX / SPIKE / OUTAGE) firing AT their thresholds
 * and NOT firing below, the brand-new-error-fingerprint spike branch, the
 * hysteresis auto-resolve (fire ≥3×, clear ≤1.5×, dead band in between), and
 * the baseline computation (trailing-24h global mean, same-hour median /
 * cold-history fallback, known-fingerprint set).
 */
import { describe, it, expect } from "vitest";
import { ALERT_CODES } from "../registry";
import {
  computeBaseline,
  detectAnomalies,
  hourBucketKey,
  lastCompletedHourKey,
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

describe("detectAnomalies — INFLUX (global)", () => {
  it("fires when last-hour total ≥3× the 24h mean AND ≥25 absolute", () => {
    const rollups = [
      bucket({ source: "a", fingerprint: "a1", count: 18 }),
      bucket({ source: "b", fingerprint: "b1", count: 12 }),
    ]; // total 30
    const out = detectAnomalies(rollups, baseline({ globalHourlyMean: 5 }), NOW);
    const influx = out.find((a) => a.code === ALERT_CODES.ANOMALY_INFLUX);
    expect(influx).toBeDefined();
    expect(influx?.action).toBe("fire");
    expect(influx?.severity).toBe("ERROR");
    expect(influx?.entityType).toBe("window");
    expect(influx?.entityId).toBe(LAST);
  });

  it("does NOT fire below the 25 absolute floor even at >3×", () => {
    const rollups = [bucket({ fingerprint: "x", count: 20 })];
    const out = detectAnomalies(rollups, baseline({ globalHourlyMean: 1 }), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_INFLUX)).toBeUndefined();
  });

  it("does NOT fire below the 3× multiplier even above 25", () => {
    const rollups = [bucket({ fingerprint: "x", count: 30 })];
    const out = detectAnomalies(rollups, baseline({ globalHourlyMean: 20 }), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_INFLUX)).toBeUndefined();
  });
});

describe("detectAnomalies — SPIKE (per source)", () => {
  it("fires when a source's last-hour count ≥3× baseline AND ≥10", () => {
    const rollups = [bucket({ source: "worker/scrape-creator", fingerprint: "s1", count: 12 })];
    const out = detectAnomalies(
      rollups,
      baseline({ perSource: { "worker/scrape-creator": 2 } }),
      NOW,
    );
    const spike = out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE);
    expect(spike).toBeDefined();
    expect(spike?.entityType).toBe("source");
    expect(spike?.entityId).toBe("worker/scrape-creator");
    expect(spike?.severity).toBe("ERROR");
  });

  it("does NOT fire below the 10 absolute floor", () => {
    const rollups = [bucket({ source: "s", fingerprint: "s1", count: 9 })];
    const out = detectAnomalies(rollups, baseline({ perSource: { s: 1 } }), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE)).toBeUndefined();
  });

  it("does NOT fire below the 3× multiplier even above 10", () => {
    const rollups = [bucket({ source: "s", fingerprint: "s1", count: 12 })];
    const out = detectAnomalies(rollups, baseline({ perSource: { s: 8 } }), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE)).toBeUndefined();
  });

  it("fires on a brand-new ERROR fingerprint repeating ≥5× even below the rate gate", () => {
    // count 5 < 10 absolute AND base 100 makes the rate branch impossible — only
    // the new-fingerprint branch can fire here.
    const rollups = [
      bucket({ source: "s", fingerprint: "brand-new", severity: "ERROR", count: 5 }),
    ];
    const out = detectAnomalies(
      rollups,
      baseline({ perSource: { s: 100 }, knownFingerprints: new Set(["old"]) }),
      NOW,
    );
    const spike = out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE);
    expect(spike).toBeDefined();
    expect(spike?.context?.reason).toBe("new-error-fingerprint");
  });

  it("does NOT treat a KNOWN fingerprint as a new-error spike", () => {
    const rollups = [
      bucket({ source: "s", fingerprint: "known", severity: "ERROR", count: 5 }),
    ];
    const out = detectAnomalies(
      rollups,
      baseline({ perSource: { s: 100 }, knownFingerprints: new Set(["known"]) }),
      NOW,
    );
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_SPIKE)).toBeUndefined();
  });
});

describe("detectAnomalies — OUTAGE (per source)", () => {
  it("fires when a CRITICAL fingerprint is sustained across 2 consecutive windows", () => {
    const rollups = [
      bucket({ source: "s", fingerprint: "c1", severity: "CRITICAL", hourBucket: PREV, count: 3 }),
      bucket({ source: "s", fingerprint: "c1", severity: "CRITICAL", hourBucket: LAST, count: 4 }),
    ];
    const out = detectAnomalies(rollups, baseline(), NOW);
    const outage = out.find((a) => a.code === ALERT_CODES.ANOMALY_OUTAGE);
    expect(outage).toBeDefined();
    expect(outage?.severity).toBe("CRITICAL");
    expect(outage?.entityId).toBe("s");
  });

  it("does NOT fire when the CRITICAL condition only appears in one window", () => {
    const rollups = [
      bucket({ source: "s", fingerprint: "c1", severity: "CRITICAL", hourBucket: LAST, count: 4 }),
    ];
    const out = detectAnomalies(rollups, baseline(), NOW);
    expect(out.find((a) => a.code === ALERT_CODES.ANOMALY_OUTAGE)).toBeUndefined();
  });
});

describe("detectAnomalies — hysteresis auto-resolve", () => {
  it("resolves an open SPIKE once the source falls to ≤1.5× baseline", () => {
    const rollups = [bucket({ source: "s", fingerprint: "s1", count: 3 })];
    const out = detectAnomalies(
      rollups,
      baseline({
        perSource: { s: 2 }, // 1.5×2 = 3 → 3 ≤ 3 resolves
        openAnomalies: [{ code: ALERT_CODES.ANOMALY_SPIKE, entityId: "s" }],
      }),
      NOW,
    );
    const resolve = out.find(
      (a) => a.action === "resolve" && a.code === ALERT_CODES.ANOMALY_SPIKE,
    );
    expect(resolve).toBeDefined();
    expect(resolve?.entityId).toBe("s");
  });

  it("does NOTHING in the dead band (between 1.5× and 3× baseline)", () => {
    const rollups = [bucket({ source: "s", fingerprint: "s1", count: 5 })];
    const out = detectAnomalies(
      rollups,
      baseline({
        perSource: { s: 2 }, // fire needs ≥6 & ≥10; resolve needs ≤3; 5 is neither
        openAnomalies: [{ code: ALERT_CODES.ANOMALY_SPIKE, entityId: "s" }],
      }),
      NOW,
    );
    expect(out).toHaveLength(0);
  });

  it("does NOT resolve a SPIKE that is still firing", () => {
    const rollups = [bucket({ source: "s", fingerprint: "s1", count: 12 })];
    const out = detectAnomalies(
      rollups,
      baseline({
        perSource: { s: 2 },
        openAnomalies: [{ code: ALERT_CODES.ANOMALY_SPIKE, entityId: "s" }],
      }),
      NOW,
    );
    expect(out.every((a) => a.action !== "resolve")).toBe(true);
    expect(out.some((a) => a.action === "fire" && a.code === ALERT_CODES.ANOMALY_SPIKE)).toBe(true);
  });

  it("resolves an open OUTAGE when the last window has no CRITICAL condition", () => {
    const rollups = [bucket({ source: "s", fingerprint: "s1", severity: "ERROR", count: 1 })];
    const out = detectAnomalies(
      rollups,
      baseline({ openAnomalies: [{ code: ALERT_CODES.ANOMALY_OUTAGE, entityId: "s" }] }),
      NOW,
    );
    const resolve = out.find(
      (a) => a.action === "resolve" && a.code === ALERT_CODES.ANOMALY_OUTAGE,
    );
    expect(resolve).toBeDefined();
  });
});

describe("computeBaseline", () => {
  it("computes the trailing-24h global hourly mean", () => {
    // 24 buckets of 10 each ending at LAST → mean 10.
    const rollups: RollupBucket[] = [];
    const lastStart = new Date("2026-07-02T13:00:00.000Z");
    for (let h = 0; h < 24; h++) {
      rollups.push(
        bucket({
          hourBucket: hourBucketKey(new Date(lastStart.getTime() - h * 3_600_000)),
          source: "s",
          fingerprint: `f${h}`,
          count: 10,
        }),
      );
    }
    const b = computeBaseline(rollups, NOW);
    expect(b.globalHourlyMean).toBe(10);
  });

  it("marks fingerprints only in the last hour as NOT known (brand-new)", () => {
    const rollups: RollupBucket[] = [
      bucket({ hourBucket: PREV, fingerprint: "old", count: 1 }),
      bucket({ hourBucket: LAST, fingerprint: "fresh", count: 1 }),
    ];
    const b = computeBaseline(rollups, NOW);
    expect(b.knownFingerprints.has("old")).toBe(true);
    expect(b.knownFingerprints.has("fresh")).toBe(false);
  });

  it("uses the same-hour median over prior days when ≥2 samples exist", () => {
    // Same hour-of-day (13:00) on prior days: counts 4 and 8 → median 6 among
    // [4,8,0,0,0,0,0] is 0; but with ≥2 non-zero samples we take the median of
    // ALL 7 samples. Here 2 non-zero, 5 zero → median of sorted = 0. Assert the
    // fallback/median contract precisely instead.
    const rollups: RollupBucket[] = [];
    const lastStart = new Date("2026-07-02T13:00:00.000Z");
    for (let d = 1; d <= 7; d++) {
      rollups.push(
        bucket({
          hourBucket: hourBucketKey(new Date(lastStart.getTime() - 24 * d * 3_600_000)),
          source: "s",
          fingerprint: `d${d}`,
          count: 6, // every prior day at 13:00 had 6 → median 6
        }),
      );
    }
    const b = computeBaseline(rollups, NOW);
    expect(b.perSource["s"]).toBe(6);
  });

  it("falls back to the trailing-24h mean when same-hour history is cold", () => {
    // Only recent (trailing-24h) data, no prior-day same-hour samples → fallback.
    // Two hours of 12 each within trailing 24h → mean = 24/24 = 1.
    const lastStart = new Date("2026-07-02T13:00:00.000Z");
    const rollups: RollupBucket[] = [
      bucket({ hourBucket: hourBucketKey(lastStart), source: "s", fingerprint: "a", count: 12 }),
      bucket({
        hourBucket: hourBucketKey(new Date(lastStart.getTime() - 3_600_000)),
        source: "s",
        fingerprint: "b",
        count: 12,
      }),
    ];
    const b = computeBaseline(rollups, NOW);
    expect(b.perSource["s"]).toBe(1);
  });
});
