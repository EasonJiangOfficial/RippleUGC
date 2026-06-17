import { describe, it, expect } from "vitest";
import { extractFeatures, type TimelinePoint } from "@/lib/sapient/features";
import { generateInsights, formatTimestamp } from "@/lib/sapient/insights";

/** Build a timeline from an attention curve, with optional per-lens overrides. */
function tl(
  attention: number[],
  overrides: Partial<
    Record<
      "emotion" | "manipulation" | "cognitive_effort" | "memory",
      number[]
    >
  > = {},
): TimelinePoint[] {
  return attention.map((a, i) => ({
    scores: {
      attention: a,
      emotion: overrides.emotion?.[i] ?? 50,
      purchase_intent: 50,
      manipulation: overrides.manipulation?.[i] ?? 45,
      cognitive_effort: overrides.cognitive_effort?.[i] ?? 50,
      memory: overrides.memory?.[i] ?? 55,
      surprise: 50,
    },
    benchmark: {
      attention: { percentile: a },
      manipulation: { percentile: 30 },
      emotion: { percentile: 26 },
    },
  }));
}

const run = (timeline: TimelinePoint[]) =>
  generateInsights(timeline, extractFeatures(timeline));

describe("formatTimestamp", () => {
  it("formats seconds as m:ss", () => {
    expect(formatTimestamp(3)).toBe("0:03");
    expect(formatTimestamp(72)).toBe("1:12");
  });
});

describe("generateInsights", () => {
  it("flags a dead zone with the longest below-average span", () => {
    const t = tl([80, 75, 70, 30, 30, 30, 30, 30, 70]);
    const ins = run(t);
    const dead = ins.find((i) => i.id === "dead_zone");
    expect(dead).toBeTruthy();
    expect(dead!.kind).toBe("predictive");
    expect(dead!.atSecond).toBe(3); // run starts at second 3
    expect(dead!.detail).toContain("0:03");
  });

  it("flags a late peak at the argmax second", () => {
    // steady, then a peak near the end → peak_placement high
    const t = tl([45, 46, 44, 45, 46, 44, 45, 46, 44, 95]);
    const ins = run(t);
    const late = ins.find((i) => i.id === "late_peak");
    expect(late).toBeTruthy();
    expect(late!.atSecond).toBe(9);
  });

  it("flags a weak opening hook", () => {
    const t = tl([20, 25, 22, 60, 62, 64, 63, 61, 60, 62]);
    const ins = run(t);
    expect(ins.find((i) => i.id === "low_hook")).toBeTruthy();
  });

  it("frames strong manipulation as positive (predictive), not a penalty", () => {
    const hot = Array(10).fill(80); // manipulation pct well above threshold
    const t = tl(Array(10).fill(55), { manipulation: hot }).map((p) => ({
      ...p,
      benchmark: { ...p.benchmark, manipulation: { percentile: 80 } },
    }));
    const ins = generateInsights(t, extractFeatures(t));
    const m = ins.find((i) => i.id === "manipulation_hot");
    expect(m).toBeTruthy();
    expect(m!.kind).toBe("predictive");
    expect(m!.detail.toLowerCase()).toContain("keep");
  });

  it("orders predictive insights ahead of descriptive ones and caps the count", () => {
    // a curve that trips several rules at once
    const t = tl(
      [20, 22, 21, 30, 30, 30, 30, 30, 90, 20],
      { cognitive_effort: Array(10).fill(85), memory: Array(10).fill(30) },
    );
    const ins = generateInsights(t, extractFeatures(t), 5);
    expect(ins.length).toBeLessThanOrEqual(5);
    // first insight must be predictive (priority ordering)
    expect(ins[0].kind).toBe("predictive");
    // descriptive rules only appear after predictive ones
    const firstDescriptive = ins.findIndex((i) => i.kind === "descriptive");
    const lastPredictive = ins.map((i) => i.kind).lastIndexOf("predictive");
    if (firstDescriptive >= 0)
      expect(firstDescriptive).toBeGreaterThan(lastPredictive - 1);
  });

  it("returns nothing for an empty timeline or null features", () => {
    expect(generateInsights([], null)).toEqual([]);
    expect(generateInsights(null, null)).toEqual([]);
  });
});
