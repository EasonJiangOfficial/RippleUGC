import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deriveScan } from "@/lib/sapient/derive";
import type { SapientScan } from "@/lib/sapient/types";

const timeline = (
  JSON.parse(
    readFileSync(join(__dirname, "fixtures", "scan-timeline.json"), "utf8"),
  ) as { timeline: unknown[] }
).timeline;

function scan(over: Partial<SapientScan> = {}): SapientScan {
  return {
    scan_id: "sc_1",
    status: "complete",
    overall_score: 64,
    grade: "B",
    duration_sec: 6,
    summary: "Solid hook, dips mid-way.",
    timeline,
    moments: [],
    ...over,
  } as SapientScan;
}

describe("deriveScan", () => {
  it("derives status, scores, outlook, insights, and calibration version", () => {
    const d = deriveScan(scan());
    expect(d.status).toBe("COMPLETE");
    expect(d.overallScore).toBe(64);
    expect(d.grade).toBe("B");
    expect(["under", "around", "above"]).toContain(d.viewOutlookTier);
    expect(d.engagementScore).toBeGreaterThanOrEqual(0);
    expect(d.engagementScore).toBeLessThanOrEqual(100);
    expect(typeof d.buyIntentScore).toBe("number");
    expect(typeof d.persuasionScore).toBe("number");
    expect(d.calibrationVersion).toBe("2026-06-12-ridge-v1");
    expect(Array.isArray(d.insights)).toBe(true);
  });

  it("normalizes terminal 'error' status to FAILED", () => {
    const d = deriveScan(scan({ status: "error" }));
    expect(d.status).toBe("FAILED");
  });

  it("returns null scores (no outlook) when the timeline is too short", () => {
    const d = deriveScan(scan({ timeline: [{ scores: { attention: 50 } }] }));
    expect(d.viewOutlookTier).toBeNull();
    expect(d.engagementScore).toBeNull();
    expect(d.insights).toEqual([]);
  });

  it("treats a running scan as in-flight (no completedAt semantics here)", () => {
    expect(deriveScan(scan({ status: "running" })).status).toBe("RUNNING");
    expect(deriveScan(scan({ status: "queued" })).status).toBe("QUEUED");
  });
});
