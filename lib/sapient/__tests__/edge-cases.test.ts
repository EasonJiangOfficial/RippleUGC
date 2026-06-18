/**
 * Sapient hardening: edge cases, malformed input, extreme values, stress, and
 * a pure end-to-end pipeline (API scan → derived row). Complements the focused
 * unit tests in features/scores/insights/derive/client/access.
 */
import { describe, it, expect } from "vitest";
import { extractFeatures, type TimelinePoint } from "@/lib/sapient/features";
import { predictViewOutlook, brainScores } from "@/lib/sapient/scores";
import { generateInsights } from "@/lib/sapient/insights";
import { deriveScan } from "@/lib/sapient/derive";
import {
  sapientScanSchema,
  normalizeStatus,
  isTerminalStatus,
  type SapientScan,
} from "@/lib/sapient/types";

const pt = (attention: number | null, extra: Record<string, number> = {}): TimelinePoint => ({
  scores: { attention, ...extra } as TimelinePoint["scores"],
  benchmark: attention != null ? { attention: { percentile: attention } } : {},
});

describe("features — malformed / extreme input", () => {
  it("returns null when attention is entirely missing", () => {
    expect(extractFeatures([pt(null), pt(null), pt(null), pt(null)])).toBeNull();
  });

  it("filters NaN / Infinity out of the series", () => {
    const tl = [pt(60), pt(Number.NaN), pt(Infinity as unknown as number), pt(40), pt(50), pt(55)];
    const f = extractFeatures(tl);
    expect(f).not.toBeNull();
    expect(Number.isFinite(f!.hook_attention)).toBe(true);
    expect(Number.isFinite(f!.att_volatility)).toBe(true);
  });

  it("handles the extremes (all 0, all 100) without NaN", () => {
    for (const v of [0, 100]) {
      const f = extractFeatures(Array.from({ length: 12 }, () => pt(v)))!;
      expect(Number.isFinite(f.dead_zone_frac)).toBe(true);
      expect(f.att_volatility).toBe(0);
      expect(Number.isFinite(predictViewOutlook(f).logMultiple)).toBe(true);
    }
  });

  it("respects the 4-second minimum boundary", () => {
    expect(extractFeatures([pt(50), pt(50), pt(50)])).toBeNull(); // 3 → null
    expect(extractFeatures([pt(50), pt(50), pt(50), pt(50)])).not.toBeNull(); // 4 → ok
  });
});

describe("scores — robustness", () => {
  it("always yields a valid tier for any finite feature vector", () => {
    for (const v of [-1e6, -10, 0, 10, 1e6]) {
      const o = predictViewOutlook({ att_volatility: v, dead_zone_frac: v, duration: v });
      expect(["under", "around", "above"]).toContain(o.tier);
      expect(Number.isFinite(o.logMultiple)).toBe(true);
    }
  });

  it("clamps brain readouts into 0–100", () => {
    const s = brainScores({ hook_attention: 9999, att_volatility: 999, hook_decay: -999, ending_lift: -999, pct_purchase_intent: 250 });
    expect(s.hookHold).toBeGreaterThanOrEqual(0);
    expect(s.hookHold).toBeLessThanOrEqual(100);
    expect(s.buyIntent).toBeLessThanOrEqual(100);
  });
});

describe("insights — bounds + ordering", () => {
  it("never returns more than the limit and keeps predictive-first", () => {
    const tl = Array.from({ length: 12 }, (_, i) =>
      pt(i < 3 ? 20 : i === 10 ? 95 : 30, { cognitive_effort: 90, memory: 30 }),
    );
    const ins = generateInsights(tl, extractFeatures(tl), 3);
    expect(ins.length).toBeLessThanOrEqual(3);
    const kinds = ins.map((i) => i.kind);
    expect(kinds.indexOf("predictive")).toBe(0);
  });
});

describe("types — status normalization + zod", () => {
  it("maps terminal 'error' to FAILED and flags terminality", () => {
    expect(normalizeStatus("error")).toBe("FAILED");
    expect(normalizeStatus("complete")).toBe("COMPLETE");
    expect(normalizeStatus("anything-else")).toBe("QUEUED");
    expect(isTerminalStatus("error")).toBe(true);
    expect(isTerminalStatus("running")).toBe(false);
  });

  it("rejects a response missing scan_id but tolerates unknown extra fields", () => {
    expect(sapientScanSchema.safeParse({ status: "complete" }).success).toBe(false);
    const ok = sapientScanSchema.safeParse({
      scan_id: "s1",
      status: "complete",
      somethingNew: 42, // forward-compat: extra fields pass
    });
    expect(ok.success).toBe(true);
  });
});

describe("stress — long timeline stays fast + correct", () => {
  it("processes a 600-second scan in well under a second", () => {
    const tl: TimelinePoint[] = Array.from({ length: 600 }, (_, i) =>
      pt(40 + ((i * 7) % 60), {
        emotion: 50,
        manipulation: 45,
        cognitive_effort: 55,
        memory: 50,
        surprise: 48,
        purchase_intent: 52,
      }),
    );
    const t0 = Date.now();
    const f = extractFeatures(tl)!;
    const outlook = predictViewOutlook(f);
    const insights = generateInsights(tl, f);
    const elapsed = Date.now() - t0;
    expect(f.duration).toBe(600);
    expect(["under", "around", "above"]).toContain(outlook.tier);
    expect(Array.isArray(insights)).toBe(true);
    expect(elapsed).toBeLessThan(500);
  });
});

describe("e2e (pure) — API scan → derived row", () => {
  it("derives a complete, internally-consistent record", () => {
    const scan: SapientScan = {
      scan_id: "s_e2e",
      status: "complete",
      overall_score: 68,
      grade: "B",
      duration_sec: 10,
      summary: "Strong open, mid dip.",
      timeline: Array.from({ length: 10 }, (_, i) => ({
        second: i,
        scores: {
          attention: i < 3 ? 75 : i < 7 ? 35 : 60,
          purchase_intent: 55,
          manipulation: 50,
          emotion: 52,
          cognitive_effort: 50,
          memory: 54,
          surprise: 49,
        },
        benchmark: { attention: { percentile: i < 3 ? 70 : 35 } },
      })),
      moments: [{ type: "drop", lens: "attention", second: 4, reason: "dip" }],
    } as SapientScan;

    const d = deriveScan(scan);
    expect(d.status).toBe("COMPLETE");
    expect(["under", "around", "above"]).toContain(d.viewOutlookTier);
    expect(d.engagementScore).not.toBeNull();
    expect(d.calibrationVersion).toBe("2026-06-12-ridge-v1");
    // a mid-video dead zone should surface as an insight
    expect(d.insights.some((i) => i.id === "dead_zone")).toBe(true);
    // every insight is timestamped or whole-video, never undefined
    for (const ins of d.insights) {
      expect(ins.atSecond === null || typeof ins.atSecond === "number").toBe(true);
    }
  });
});
