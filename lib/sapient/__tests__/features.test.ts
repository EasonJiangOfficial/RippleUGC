/**
 * Feature-extraction parity: the TS port (lib/sapient/features.ts) must
 * reproduce the Python backtest extractor (scripts/sapient-analyze.py) exactly,
 * or production scoring would diverge from the calibrated model.
 *
 * - "golden" test: a real scan timeline + the Python-computed feature vector,
 *   asserted to match within float tolerance.
 * - synthetic tests: hand-computed temporal features for a known curve.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractFeatures, type TimelinePoint } from "@/lib/sapient/features";

const fx = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, "fixtures", name), "utf8"));

describe("extractFeatures — parity with the Python backtest extractor", () => {
  it("reproduces the Python feature vector on a real scan timeline", () => {
    const { timeline } = fx("scan-timeline.json") as {
      timeline: TimelinePoint[];
    };
    const golden = fx("scan-features.golden.json") as Record<string, number>;

    const feats = extractFeatures(timeline);
    expect(feats).not.toBeNull();
    for (const [key, expected] of Object.entries(golden)) {
      expect(feats![key], `feature ${key}`).toBeCloseTo(expected, 9);
    }
  });
});

describe("extractFeatures — temporal shape on a known curve", () => {
  // attention curve: hook strong, dips to a dead zone, late peak, low ending.
  const att = [80, 70, 60, 40, 40, 40, 40, 40, 90, 30];
  const timeline: TimelinePoint[] = att.map((a) => ({
    scores: {
      attention: a,
      emotion: 50,
      purchase_intent: 50,
      manipulation: 50,
      cognitive_effort: 50,
      memory: 50,
      surprise: 50,
    },
    benchmark: { attention: { percentile: a } },
  }));

  const f = extractFeatures(timeline)!;

  it("computes duration + hook from the first 3 seconds", () => {
    expect(f.duration).toBe(10);
    expect(f.hook_attention).toBeCloseTo(70, 9); // mean(80,70,60)
  });

  it("hook_decay is negative when attention drops after the hook", () => {
    // mean(att[3..7]=40) - hook(70) = -30
    expect(f.hook_decay).toBeCloseTo(-30, 9);
  });

  it("dead_zone_frac counts seconds below mean-5", () => {
    // mean = 53; below 48 → the five 40s + the 30 = 6 of 10
    expect(f.dead_zone_frac).toBeCloseTo(0.6, 9);
  });

  it("peak_placement is the argmax index normalized (late peak → high)", () => {
    // peak at index 8 of 10 → 8/9
    expect(f.peak_placement).toBeCloseTo(8 / 9, 9);
  });

  it("ending_lift compares the last 3s to the mean", () => {
    // mean(40,90,30)=53.333 - mean(53) = 0.333
    expect(f.ending_lift).toBeCloseTo(53.333333333333336 - 53, 9);
  });

  it("returns null for a timeline too short to be meaningful", () => {
    expect(extractFeatures([{ scores: { attention: 50 } }])).toBeNull();
    expect(extractFeatures([])).toBeNull();
    expect(extractFeatures(null)).toBeNull();
  });

  it("falls back to raw-score mean when benchmark percentiles are absent", () => {
    const noBench: TimelinePoint[] = [60, 60, 60, 60].map((a) => ({
      scores: { attention: a, emotion: 42 },
    }));
    const ff = extractFeatures(noBench)!;
    expect(ff.pct_emotion).toBeCloseTo(42, 9); // no benchmark → raw mean
    expect(ff.raw_emotion).toBeCloseTo(42, 9);
  });
});
