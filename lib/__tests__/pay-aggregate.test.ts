/**
 * Tests for lib/pay-aggregate.ts — the SHARED canonical pay model used by both
 * lib/pay-cycle-service.ts and app/api/brand/creators/[id]/videos. Locks in the
 * aggregate-bonus contract so the two callers can never diverge (Codex #221).
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  resolveRowRate,
  computeAggregatePay,
  type AggregateVideoInput,
  type FallbackRate,
  type ResolvedRate,
} from "@/lib/pay-aggregate";

const fallback: FallbackRate = {
  paymentPerVideo: 25,
  basePayMinViews: 1000,
  viewBonuses: [{ views: 100000, bonus: 100 }],
  viewBonusMode: "REPLACE",
};

const rate: ResolvedRate = {
  paymentPerVideo: 25,
  basePayMinViews: 1000,
  viewBonuses: [{ views: 100000, bonus: 100 }],
  viewBonusMode: "REPLACE",
};

function video(over: Partial<AggregateVideoInput> = {}): AggregateVideoInput {
  return {
    bestViews: 0,
    rate,
    override: null,
    excluded: false,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    ...over,
  };
}

describe("resolveRowRate", () => {
  it("uses the campaign fallback when the row has no snapshot", () => {
    const r = resolveRowRate(
      {
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
      },
      fallback,
    );
    expect(r.paymentPerVideo).toBe(25);
    expect(r.basePayMinViews).toBe(1000);
  });

  it("uses the row snapshot when present", () => {
    const r = resolveRowRate(
      {
        paymentPerVideoSnapshot: new Prisma.Decimal(40),
        basePayMinViewsSnapshot: 2000,
        viewBonusesSnapshot: [{ views: 50000, bonus: 70 }] as unknown as Prisma.JsonValue,
        viewBonusModeSnapshot: "STACK",
      },
      fallback,
    );
    expect(r.paymentPerVideo).toBe(40);
    expect(r.basePayMinViews).toBe(2000);
    expect(r.viewBonusMode).toBe("STACK");
  });

  it("falls back when the row is undefined (no linked PlatformPost)", () => {
    const r = resolveRowRate(undefined, fallback);
    expect(r.paymentPerVideo).toBe(25);
  });
});

describe("computeAggregatePay — aggregate bonus, never per-video", () => {
  it("applies ONE bonus tier even when several videos clear it (REPLACE)", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 120000 }),
      video({ bestViews: 150000 }),
    ]);
    expect(agg.totalViews).toBe(270000);
    // ONE $100 bonus, not two.
    expect(agg.bonusPay.toNumber()).toBe(100);
    // REPLACE: max(baseSum=50, bonus=100) = 100.
    expect(agg.totalPay.toNumber()).toBe(100);
  });

  it("reaches a tier only on summed views (under-pay fix)", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 60000 }),
      video({ bestViews: 60000 }),
    ]);
    expect(agg.totalViews).toBe(120000);
    expect(agg.bonusPay.toNumber()).toBe(100);
    expect(agg.totalPay.toNumber()).toBe(100);
  });

  it("STACK mode adds the single aggregate bonus to summed base pay", () => {
    const stackRate: ResolvedRate = { ...rate, viewBonusMode: "STACK" };
    const agg = computeAggregatePay([
      video({ bestViews: 120000, rate: stackRate }),
      video({ bestViews: 150000, rate: stackRate }),
    ]);
    // base 50 + ONE bonus 100 = 150.
    expect(agg.totalPay.toNumber()).toBe(150);
    expect(agg.basePay.toNumber()).toBe(50);
  });

  it("excludes a flagged video from pay AND from the bonus aggregate", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 60000 }),
      video({ bestViews: 60000, excluded: true }),
    ]);
    expect(agg.videoCount).toBe(1);
    expect(agg.totalViews).toBe(60000);
    expect(agg.bonusPay.toNumber()).toBe(0);
    expect(agg.totalPay.toNumber()).toBe(25);
  });

  it("override wins for its video but its views still feed the aggregate", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 60000, override: new Prisma.Decimal(40) }),
      video({ bestViews: 60000 }),
    ]);
    expect(agg.totalViews).toBe(120000);
    expect(agg.bonusPay.toNumber()).toBe(100);
    // basePay reported = base(25) + override(40) = 65.
    expect(agg.basePay.toNumber()).toBe(65);
    // REPLACE: max(baseSum=25, bonus=100)=100, + overrideSum(40) = 140.
    expect(agg.totalPay.toNumber()).toBe(140);
  });

  it("gates per-video base pay on each video's own min-views threshold", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 500 }), // under 1000 → no base
      video({ bestViews: 5000 }), // clears → +25
    ]);
    expect(agg.qualifiedVideoCount).toBe(1);
    expect(agg.basePay.toNumber()).toBe(25);
  });

  it("picks the bonus-tier table from the chronologically-latest video", () => {
    const oldRate: ResolvedRate = {
      ...rate,
      viewBonuses: [{ views: 100000, bonus: 999 }],
    };
    const newRate: ResolvedRate = {
      ...rate,
      viewBonuses: [{ views: 100000, bonus: 100 }],
    };
    const agg = computeAggregatePay([
      video({
        bestViews: 60000,
        rate: oldRate,
        postedAt: new Date("2026-05-01T00:00:00Z"),
      }),
      video({
        bestViews: 60000,
        rate: newRate,
        postedAt: new Date("2026-05-10T00:00:00Z"),
      }),
    ]);
    // The later deal's tier table ($100) wins deterministically.
    expect(agg.bonusPay.toNumber()).toBe(100);
  });
});

/**
 * The brand-side "match / unmatch a video TO the campaign" toggle drives the
 * `excluded` input here (matched → excluded:false, unmatched → excluded:true).
 * These cases prove the payout RECOMPUTE honors that toggle exactly: an
 * unmatched video leaves the total AND the bonus aggregate; re-matching restores
 * both; the toggle is per-video; it dedups by UnifiedVideo group (the caller
 * collapses a group to one input); and it interacts correctly with overrides.
 */
describe("computeAggregatePay — match/unmatch toggle drives the recompute", () => {
  it("unmatching a video removes it from the total AND the bonus tier", () => {
    // Two 60k videos together clear the 100k bonus tier → $100 (REPLACE).
    const bothMatched = computeAggregatePay([
      video({ bestViews: 60000 }),
      video({ bestViews: 60000 }),
    ]);
    expect(bothMatched.totalViews).toBe(120000);
    expect(bothMatched.bonusPay.toNumber()).toBe(100);
    expect(bothMatched.totalPay.toNumber()).toBe(100);

    // Unmatch one (excluded:true). Now only 60k views → tier NOT reached, and
    // the unmatched video pays $0. Total drops to a single base pay ($25).
    const oneUnmatched = computeAggregatePay([
      video({ bestViews: 60000 }),
      video({ bestViews: 60000, excluded: true }),
    ]);
    expect(oneUnmatched.videoCount).toBe(1);
    expect(oneUnmatched.totalViews).toBe(60000);
    expect(oneUnmatched.bonusPay.toNumber()).toBe(0);
    expect(oneUnmatched.totalPay.toNumber()).toBe(25);
  });

  it("re-matching a previously-unmatched video restores its pay + bonus", () => {
    const unmatched = computeAggregatePay([
      video({ bestViews: 60000 }),
      video({ bestViews: 60000, excluded: true }),
    ]);
    expect(unmatched.totalPay.toNumber()).toBe(25);

    // Flip the toggle back on (matched → excluded:false): full state returns.
    const reMatched = computeAggregatePay([
      video({ bestViews: 60000 }),
      video({ bestViews: 60000, excluded: false }),
    ]);
    expect(reMatched.videoCount).toBe(2);
    expect(reMatched.totalViews).toBe(120000);
    expect(reMatched.bonusPay.toNumber()).toBe(100);
    expect(reMatched.totalPay.toNumber()).toBe(100);
  });

  it("unmatching is per-video — other videos keep counting", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 5000 }), // matched → +25
      video({ bestViews: 5000, excluded: true }), // unmatched → $0
      video({ bestViews: 5000 }), // matched → +25
    ]);
    expect(agg.videoCount).toBe(2);
    expect(agg.qualifiedVideoCount).toBe(2);
    expect(agg.totalPay.toNumber()).toBe(50);
  });

  it("a cross-platform video unmatched once is dropped ONCE (UnifiedVideo dedup)", () => {
    // The caller (pay-cycle-service / videos route) collapses a UnifiedVideo
    // group's IG+TikTok rows into ONE input and marks it excluded when ANY row
    // is flagged. So unmatching the group contributes a single excluded input —
    // never double-counted, never half-paid.
    const matched = computeAggregatePay([video({ bestViews: 80000 })]);
    expect(matched.totalPay.toNumber()).toBe(25);

    const unmatched = computeAggregatePay([
      video({ bestViews: 80000, excluded: true }),
    ]);
    expect(unmatched.videoCount).toBe(0);
    expect(unmatched.totalViews).toBe(0);
    expect(unmatched.totalPay.toNumber()).toBe(0);
  });

  it("unmatching an override video removes BOTH its override and its views", () => {
    // Matched: override(40) rides on base; its 60k views feed the aggregate with
    // the other 60k to reach the 100k tier → REPLACE max(25,100)+40 = 140.
    const matched = computeAggregatePay([
      video({ bestViews: 60000, override: new Prisma.Decimal(40) }),
      video({ bestViews: 60000 }),
    ]);
    expect(matched.totalPay.toNumber()).toBe(140);

    // Unmatch the override video: its override AND its views leave. Now only the
    // plain 60k video remains → no tier, just its $25 base. The manual override
    // does NOT survive an unmatch.
    const unmatched = computeAggregatePay([
      video({ bestViews: 60000, override: new Prisma.Decimal(40), excluded: true }),
      video({ bestViews: 60000 }),
    ]);
    expect(unmatched.overrideSum.toNumber()).toBe(0);
    expect(unmatched.totalViews).toBe(60000);
    expect(unmatched.totalPay.toNumber()).toBe(25);
  });
});
