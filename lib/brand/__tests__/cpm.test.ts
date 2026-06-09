/**
 * Unit tests for the brand CPM / cost-per-download math (`lib/brand/cpm.ts`).
 *
 * Pinned invariants:
 *  - CPM = paid / views × 1000, with the overall + per-creator cases reconciling
 *    (same pure function drives both).
 *  - Zero/negative/nullish views → null (never NaN/Infinity) so the UI renders
 *    "—"; a real $0 spend over positive views is a genuine $0 CPM (not null).
 *  - Cost per download = paid / downloads with the same null-safe semantics.
 *  - The formatter renders cents and maps null → the empty label.
 */
import { describe, it, expect } from "vitest";
import { cpm, costPerDownload, fmtCpm } from "@/lib/brand/cpm";

describe("cpm — paid / views × 1000", () => {
  it("computes the textbook CPM ($500 over 100k views → $5)", () => {
    expect(cpm(500, 100_000)).toBe(5);
  });

  it("matches the per-creator basis (paid ÷ views × 1000) for a single creator", () => {
    // $30 paid, 12,000 views → 30 / 12000 * 1000 = $2.50.
    expect(cpm(30, 12_000)).toBeCloseTo(2.5, 10);
  });

  it("overall CPM == sum(paid)/sum(views)×1000 (blended, reconciles with per-creator)", () => {
    // Two creators: ($40, 20k) and ($10, 5k). Blended = 50 / 25000 * 1000 = $2.
    const blended = cpm(40 + 10, 20_000 + 5_000);
    expect(blended).toBe(2);
  });

  it("zero views → null (no divide-by-zero; UI shows —)", () => {
    expect(cpm(100, 0)).toBeNull();
  });

  it("nullish / undefined views → null", () => {
    expect(cpm(100, null)).toBeNull();
    expect(cpm(100, undefined)).toBeNull();
  });

  it("negative views are treated as no-views → null", () => {
    expect(cpm(100, -5)).toBeNull();
  });

  it("NaN views → null (never NaN out)", () => {
    expect(cpm(100, Number.NaN)).toBeNull();
  });

  it("$0 paid over positive views is a real $0 CPM (NOT null)", () => {
    expect(cpm(0, 50_000)).toBe(0);
  });

  it("nullish paid coalesces to 0 (still a number when views > 0)", () => {
    expect(cpm(null, 1_000)).toBe(0);
    expect(cpm(undefined, 1_000)).toBe(0);
  });

  it("negative paid coalesces to 0 (no negative CPM)", () => {
    expect(cpm(-50, 1_000)).toBe(0);
  });

  it("never returns Infinity for any finite paid with zero views", () => {
    expect(Number.isFinite(cpm(1e9, 0) as number)).toBe(false); // null, not Infinity
    expect(cpm(1e9, 0)).toBeNull();
  });

  it("handles very large views without precision blowups", () => {
    expect(cpm(1000, 1_000_000_000)).toBeCloseTo(0.001, 12);
  });
});

describe("costPerDownload — paid / downloads", () => {
  it("computes the textbook cost per download ($300 over 150 downloads → $2)", () => {
    expect(costPerDownload(300, 150)).toBe(2);
  });

  it("zero downloads → null (UI shows 'add downloads')", () => {
    expect(costPerDownload(300, 0)).toBeNull();
  });

  it("nullish downloads → null", () => {
    expect(costPerDownload(300, null)).toBeNull();
    expect(costPerDownload(300, undefined)).toBeNull();
  });

  it("negative downloads → null", () => {
    expect(costPerDownload(300, -10)).toBeNull();
  });

  it("$0 spend over positive downloads is a real $0 (NOT null)", () => {
    expect(costPerDownload(0, 100)).toBe(0);
  });

  it("fractional result is preserved (not rounded here)", () => {
    expect(costPerDownload(10, 3)).toBeCloseTo(3.3333333, 6);
  });
});

describe("fmtCpm — money formatting with cents", () => {
  it("formats a number to USD with two decimals", () => {
    expect(fmtCpm(2.5)).toBe("$2.50");
    expect(fmtCpm(0)).toBe("$0.00");
    expect(fmtCpm(1234.5)).toBe("$1,234.50");
  });

  it("null → the default empty label '—'", () => {
    expect(fmtCpm(null)).toBe("—");
  });

  it("null → a custom empty label when provided", () => {
    expect(fmtCpm(null, "add downloads")).toBe("add downloads");
  });
});
