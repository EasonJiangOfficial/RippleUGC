import { describe, it, expect } from "vitest";
import {
  predictViewOutlook,
  brainScores,
  type ViewOutlook,
} from "@/lib/sapient/scores";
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

describe("brainScores — descriptive readouts", () => {
  const outlook = (logMultiple: number): ViewOutlook => ({
    tier: "around",
    logMultiple,
    typicalMultiple: 1.4,
    calibrationVersion: "test",
  });

  it("blends attention + emotion for engagement (70/30)", () => {
    const s = brainScores(
      { pct_attention: 80, pct_emotion: 60, pct_purchase_intent: 70, pct_manipulation: 50 },
      outlook(0),
    );
    expect(s.engagement).toBe(74); // 0.7*80 + 0.3*60
    expect(s.buyIntent).toBe(70);
  });

  it("discounts conversion as manipulation runs hot", () => {
    const neutral = brainScores(
      { pct_purchase_intent: 70, pct_manipulation: 50 },
      outlook(0),
    );
    expect(neutral.conversion).toBe(70); // no penalty at neutral

    const coercive = brainScores(
      { pct_purchase_intent: 70, pct_manipulation: 100 },
      outlook(0),
    );
    expect(coercive.conversion).toBe(49); // 70 * (1 - 0.3)
  });

  it("maps the model's logMultiple to a 0-100 virality feel via logistic", () => {
    expect(brainScores({}, outlook(0)).viralityFeel).toBe(50); // logistic(0)
    expect(brainScores({}, outlook(10)).viralityFeel).toBe(100);
    expect(brainScores({}, outlook(-10)).viralityFeel).toBe(0);
  });

  it("defaults missing lenses to the neutral midpoint (50)", () => {
    const s = brainScores({}, outlook(0));
    expect(s.buyIntent).toBe(50);
    expect(s.engagement).toBe(50);
  });
});
