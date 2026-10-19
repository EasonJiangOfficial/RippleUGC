/**
 * Ripple's average pay per video (the Money Lost estimate's last fallback):
 * the same per-row rule as GET /api/finances, unknown and unpayable rows out.
 */
import { describe, it, expect } from "vitest";
import { averagePayPerVideo } from "@/lib/finances/platform-rate";

function row(p: Partial<Parameters<typeof averagePayPerVideo>[0][number]> = {}) {
  return {
    viewCount: 1000,
    manualEarningsOverride: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "STACK",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    ...p,
  } as Parameters<typeof averagePayPerVideo>[0][number];
}

describe("averagePayPerVideo", () => {
  it("averages base pay, overrides and CPM; skips unpayable and unknown rows", () => {
    const avg = averagePayPerVideo([
      row({ paymentPerVideoSnapshot: 10 as never }),
      row({ manualEarningsOverride: 30 }),
      row({ cpmRateSnapshot: 2 as never, viewCount: 5000 }), // $10 CPM
      row(), // no payable component: out
      row({ paymentPerVideoSnapshot: 10 as never, basePayMinViewsSnapshot: 500, viewCount: 0 }), // unknown: out
      row({ paymentPerVideoSnapshot: 10 as never, basePayMinViewsSnapshot: 5000, viewCount: 100 }), // known $0: in
    ]);
    expect(avg).toBe(12.5); // (10 + 30 + 10 + 0) / 4
  });

  it("is null with nothing to average", () => {
    expect(averagePayPerVideo([])).toBeNull();
    expect(averagePayPerVideo([row()])).toBeNull();
  });
});
