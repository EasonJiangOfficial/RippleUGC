import { describe, it, expect } from "vitest";
import { predictViewOutlook, brainScores } from "@/lib/sapient/scores";
import {
  VIEW_OUTLOOK_MODEL,
  type CalibrationModel,
} from "@/lib/sapient/calibration";
import type { SapientFeatures } from "@/lib/sapient/features";

// A tiny synthetic model so we can drive logMultiple precisely and probe the
// exact 3-tier boundaries.
const synthetic: CalibrationModel = {
  version: "test",
  features: ["f"],
  mu: [0],
  sd: [1],
  weights: { f: 1 },
  intercept: 0,
  tierEdges: { under: Math.log2(0.75), above: Math.log2(2) }, // -0.415, 1.0
};

describe("predictViewOutlook — tier boundaries", () => {
  it("buckets below the under-edge as 'under'", () => {
    const o = predictViewOutlook({ f: -1 }, synthetic);
    expect(o.logMultiple).toBeCloseTo(-1, 9);
    expect(o.tier).toBe("under");
  });

  it("buckets the neutral middle as 'around'", () => {
    expect(predictViewOutlook({ f: 0 }, synthetic).tier).toBe("around");
    // just under the above-edge stays 'around'
    expect(predictViewOutlook({ f: 0.99 }, synthetic).tier).toBe("around");
  });

  it("buckets at/above the above-edge as 'above'", () => {
    expect(predictViewOutlook({ f: 1.0 }, synthetic).tier).toBe("above");
    expect(predictViewOutlook({ f: 3 }, synthetic).tier).toBe("above");
  });

  it("flags 'leaning' only within ±0.1 of a tier edge", () => {
    // just inside the under-edge (−0.415 + 0.05) → around, leaning below
    expect(predictViewOutlook({ f: -0.37 }, synthetic).leaning).toBe("below");
    // just inside the above-edge (1.0 − 0.05) → around, leaning above
    expect(predictViewOutlook({ f: 0.95 }, synthetic).leaning).toBe("above");
    // comfortably mid-tier → no lean
    expect(predictViewOutlook({ f: 0.3 }, synthetic).leaning).toBeNull();
    // a hard 'under' tier never leans
    expect(predictViewOutlook({ f: -2 }, synthetic).leaning).toBeNull();
  });

  it("standardizes before applying the weight", () => {
    const m: CalibrationModel = { ...synthetic, mu: [10], sd: [2] };
    // (14-10)/2 = 2 → logMult 2 → above
    const o = predictViewOutlook({ f: 14 }, m);
    expect(o.logMultiple).toBeCloseTo(2, 9);
  });

  it("skips missing/non-finite features (contributes 0)", () => {
    const o = predictViewOutlook({}, synthetic); // f absent → just intercept
    expect(o.logMultiple).toBeCloseTo(0, 9);
    expect(o.tier).toBe("around");
  });
});

describe("predictViewOutlook — real fitted model", () => {
  it("returns the intercept when every feature sits at its mean (z=0)", () => {
    const atMean: SapientFeatures = {};
    VIEW_OUTLOOK_MODEL.features.forEach((name, i) => {
      atMean[name] = VIEW_OUTLOOK_MODEL.mu[i];
    });
    const o = predictViewOutlook(atMean);
    expect(o.logMultiple).toBeCloseTo(VIEW_OUTLOOK_MODEL.intercept, 9);
    // intercept 1.0155 ≥ above-edge 1.0 → "above"
    expect(o.tier).toBe("above");
    expect(o.calibrationVersion).toBe(VIEW_OUTLOOK_MODEL.version);
    expect(o.typicalMultiple).toBe(3.24);
  });
});

describe("brainScores — Hook & Hold + descriptive readouts", () => {
  it("scores Hook & Hold 50 at the backtest mean, higher for a stronger hook", () => {
    // All shape features at their calibration mean → exactly the 50th percentile.
    const atMean = brainScores({
      hook_attention: 54.4729,
      att_volatility: 1.7659,
      hook_decay: -0.1862,
      ending_lift: -2.1069,
      pct_purchase_intent: 70,
    });
    expect(atMean.hookHold).toBe(50);
    expect(atMean.buyIntent).toBe(70);
    // Strengthen ONLY the hook (the dominant positive term) → score rises.
    const strongerHook = brainScores({
      hook_attention: 75,
      att_volatility: 1.7659,
      hook_decay: -0.1862,
      ending_lift: -2.1069,
    });
    expect(strongerHook.hookHold).toBeGreaterThan(50);
  });

  it("surfaces persuasion as descriptive context, NOT a conversion penalty", () => {
    // manipulation correlates positively with views (+0.205); we never discount.
    const s = brainScores({ pct_purchase_intent: 70, pct_manipulation: 90 });
    expect(s.persuasion).toBe(90); // raw percentile, no discounting
    expect(s.buyIntent).toBe(70); // unaffected by manipulation
  });

  it("defaults missing features to the neutral midpoint (50)", () => {
    const s = brainScores({});
    expect(s.buyIntent).toBe(50);
    expect(s.hookHold).toBe(50); // all shape features fall back to their mean → 50th pct
    expect(s.persuasion).toBe(50);
  });
});
