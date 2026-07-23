/**
 * Combined bonus lanes — view bonuses AND CPM active on the SAME deal.
 *
 * The owner request (2026-07-22): a campaign may pay base + view bonuses +
 * CPM together, or either one alone, or neither. The aggregate engine
 * (lib/pay-aggregate computeAggregatePay) always supported a both-active
 * structure (legacy rows), composed as:
 *
 *   bonusLane = viewBonusMode REPLACE → max(baseSum, bonus) | ADD → baseSum + bonus
 *   total     = cpmMode      REPLACE → max(bonusLane, cpm)  | ADD → bonusLane + cpm
 *
 * This suite PINS that math exactly — each single mode's outputs are
 * regression-pinned unchanged, the both-active composition is pinned
 * component-by-component (so dropping base, bonus, or CPM from the combined
 * sum fails), and snapshot resolution keeps existing videos on their original
 * single-lane structure after a campaign switches to Both.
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

const noCpm: Pick<
  ResolvedRate,
  | "cpmRatePerUnit"
  | "cpmViewUnit"
  | "cpmCapViews"
  | "cpmTiers"
  | "cpmMode"
  | "cpmMinViews"
  | "tierEvaluationMode"
> = {
  cpmRatePerUnit: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: [],
  cpmMode: "ADD",
  cpmMinViews: null,
  tierEvaluationMode: "PER_VIDEO",
};

/** Base $25 gated at 1k views — the suite's shared base lane. */
const baseOnly: ResolvedRate = {
  paymentPerVideo: 25,
  basePayMinViews: 1000,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  ...noCpm,
};

function video(over: Partial<AggregateVideoInput> = {}): AggregateVideoInput {
  return {
    bestViews: 0,
    rate: baseOnly,
    override: null,
    excluded: false,
    postedAt: new Date("2026-07-01T00:00:00Z"),
    dealKey: "d0",
    ...over,
  };
}

const n = (d: Prisma.Decimal) => d.toNumber();

// ─── Regression pins: each single mode's EXACT current outputs ──────────────

describe("single modes unchanged (regression pins)", () => {
  it("none: base pay only, min-views gate intact", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 5000, dealKey: "a" }),
      video({ bestViews: 500, dealKey: "b" }), // below 1k gate
    ]);
    expect(n(agg.basePaySum)).toBe(25);
    expect(n(agg.bonusPay)).toBe(0);
    expect(n(agg.cpmPay)).toBe(0);
    expect(n(agg.totalPay)).toBe(25);
    expect(agg.qualifiedVideoCount).toBe(1);
  });

  it("view bonuses only (REPLACE): one aggregate bonus vs base sum", () => {
    const rate: ResolvedRate = {
      ...baseOnly,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "REPLACE",
    };
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate, dealKey: "a" }),
      video({ bestViews: 60000, rate, dealKey: "b" }),
    ]);
    // totalViews 120k crosses 100k → bonus $100 replaces base sum $50.
    expect(n(agg.basePaySum)).toBe(50);
    expect(n(agg.bonusPay)).toBe(100);
    expect(n(agg.totalPay)).toBe(100);
  });

  it("view bonuses only (ADD): bonus stacks on base sum", () => {
    const rate: ResolvedRate = {
      ...baseOnly,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "ADD",
    };
    const agg = computeAggregatePay([
      video({ bestViews: 120000, rate, dealKey: "a" }),
    ]);
    expect(n(agg.totalPay)).toBe(125);
  });

  it("CPM only: flat rate per unit, no bonus interference", () => {
    const rate: ResolvedRate = {
      ...baseOnly,
      cpmRatePerUnit: 2,
      cpmViewUnit: 1000,
    };
    const agg = computeAggregatePay([
      video({ bestViews: 50000, rate, dealKey: "a" }),
    ]);
    // $25 base + 50 units × $2 = $125
    expect(n(agg.basePaySum)).toBe(25);
    expect(n(agg.cpmPay)).toBe(100);
    expect(n(agg.bonusPay)).toBe(0);
    expect(n(agg.totalPay)).toBe(125);
  });
});

// ─── Both active: base + view bonus + CPM on one deal ───────────────────────

describe("both lanes active (view bonuses + CPM together)", () => {
  const both: ResolvedRate = {
    ...baseOnly,
    viewBonuses: [
      { views: 50000, bonus: 40 },
      { views: 100000, bonus: 100 },
    ],
    viewBonusMode: "ADD",
    cpmRatePerUnit: 2,
    cpmViewUnit: 1000,
  };

  it("one video earns base + bonus + CPM, each computed as in isolation", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate: both, dealKey: "a" }),
    ]);
    // base $25 (≥1k), bonus $40 (60k ≥ 50k tier), CPM 60 × $2 = $120.
    expect(n(agg.basePaySum)).toBe(25);
    expect(n(agg.bonusPay)).toBe(40);
    expect(n(agg.cpmPay)).toBe(120);
    // MUTATION PIN: the total is exactly the three components' sum — dropping
    // any one of base / bonus / CPM fails this equality.
    expect(n(agg.totalPay)).toBe(25 + 40 + 120);
    expect(n(agg.totalPay)).toBe(185);
  });

  it("cycle aggregation: bonus matched ONCE on summed views, CPM per video, base per qualifying video", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate: both, dealKey: "a" }),
      video({ bestViews: 50000, rate: both, dealKey: "b" }),
      video({ bestViews: 500, rate: both, dealKey: "c" }), // below base gate; CPM still pays
    ]);
    // totalViews 110.5k → ONE bonus $100 (not per video).
    expect(agg.totalViews).toBe(110500);
    expect(n(agg.bonusPay)).toBe(100);
    // base: two videos ≥ 1k → $50. CPM: (60 + 50 + 0.5) units × $2 = $221.
    expect(n(agg.basePaySum)).toBe(50);
    expect(n(agg.cpmPay)).toBe(221);
    expect(n(agg.totalPay)).toBe(50 + 100 + 221);
  });

  it("bonusMode REPLACE with CPM: max(base, bonus) then CPM rides on top", () => {
    const rate: ResolvedRate = { ...both, viewBonusMode: "REPLACE" };
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate, dealKey: "a" }),
    ]);
    // max($25 base, $40 bonus) = $40, + CPM $120.
    expect(n(agg.totalPay)).toBe(160);
  });

  it("cpmMode REPLACE with bonuses: the better of the bonus lane vs the CPM lane", () => {
    const rate: ResolvedRate = { ...both, cpmMode: "REPLACE" };
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate, dealKey: "a" }),
    ]);
    // bonus lane $25 + $40 = $65; CPM lane $120 → max = $120.
    expect(n(agg.totalPay)).toBe(120);

    const lowCpm: ResolvedRate = { ...rate, cpmRatePerUnit: 0.5 };
    const agg2 = computeAggregatePay([
      video({ bestViews: 60000, rate: lowCpm, dealKey: "a" }),
    ]);
    // bonus lane $65 vs CPM $30 → bonus lane wins.
    expect(n(agg2.totalPay)).toBe(65);
  });

  it("CPM tiers + view-bonus tiers on the SAME video", () => {
    const rate: ResolvedRate = {
      ...baseOnly,
      viewBonuses: [{ views: 50000, bonus: 40 }],
      viewBonusMode: "ADD",
      cpmRatePerUnit: 1,
      cpmViewUnit: 1000,
      cpmTiers: [{ views: 50000, ratePerUnit: 3 }],
    };
    const agg = computeAggregatePay([
      video({ bestViews: 80000, rate, dealKey: "a" }),
    ]);
    // Bonus $40. CPM marginal: 50 units × $1 + 30 units × $3 = $140.
    expect(n(agg.bonusPay)).toBe(40);
    expect(n(agg.cpmPay)).toBe(140);
    expect(n(agg.totalPay)).toBe(25 + 40 + 140);
  });

  it("CPM view cap respected while bonuses stay active", () => {
    const rate: ResolvedRate = {
      ...both,
      cpmCapViews: 30000,
    };
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate, dealKey: "a" }),
    ]);
    // CPM capped at 30k views → 30 × $2 = $60; bonus still $40 on 60k views.
    expect(n(agg.cpmPay)).toBe(60);
    expect(n(agg.bonusPay)).toBe(40);
    expect(n(agg.totalPay)).toBe(25 + 40 + 60);
  });

  it("cpmMinViews floor applies inside the CPM lane only — bonus lane unaffected", () => {
    const rate: ResolvedRate = {
      ...both,
      cpmMinViews: 100000,
    };
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate, dealKey: "a" }),
    ]);
    // 60k < 100k CPM floor → CPM $0; base + bonus unchanged.
    expect(n(agg.cpmPay)).toBe(0);
    expect(n(agg.totalPay)).toBe(65);
  });

  it("excluded and overridden videos compose as before under both lanes", () => {
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate: both, dealKey: "a" }),
      video({
        bestViews: 40000,
        rate: both,
        dealKey: "b",
        override: new Prisma.Decimal(77),
      }),
      video({ bestViews: 999999, rate: both, dealKey: "c", excluded: true }),
    ]);
    // Excluded contributes nothing. Override video: $77, its views still
    // aggregate for the bonus (60k + 40k = 100k → $100 tier).
    expect(agg.totalViews).toBe(100000);
    expect(n(agg.bonusPay)).toBe(100);
    // base $25 (video a only), CPM $120 (video a only — override pays no CPM).
    expect(n(agg.basePaySum)).toBe(25);
    expect(n(agg.cpmPay)).toBe(120);
    expect(n(agg.totalPay)).toBe(25 + 100 + 120 + 77);
  });
});

// ─── Snapshot behavior: existing videos keep their original structure ───────

describe("rate snapshots pin existing videos after a switch to Both", () => {
  const bothFallback: FallbackRate = {
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: [{ views: 50000, bonus: 40 }],
    viewBonusMode: "ADD",
    cpmRatePerUnit: 2,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: [],
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
  };

  it("a video snapshotted under bonuses-only NEVER gains the CPM lane", () => {
    const r = resolveRowRate(
      {
        paymentPerVideoSnapshot: new Prisma.Decimal(20),
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: [{ views: 50000, bonus: 30 }],
        viewBonusModeSnapshot: "ADD",
        cpmRateSnapshot: null,
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: null,
        cpmTiersSnapshot: null,
        cpmModeSnapshot: "ADD",
        cpmMinViewsSnapshot: null,
        tierEvaluationModeSnapshot: "PER_VIDEO",
      },
      bothFallback,
    );
    expect(r.cpmRatePerUnit).toBeNull();
    expect(r.cpmTiers).toEqual([]);
    expect(r.viewBonuses).toEqual([{ views: 50000, bonus: 30 }]);
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate: r, dealKey: "a" }),
    ]);
    // Old structure: $20 base + $30 bonus, NO CPM despite the campaign's
    // current both-lane rate.
    expect(n(agg.cpmPay)).toBe(0);
    expect(n(agg.totalPay)).toBe(50);
  });

  it("a snapshotless legacy row falls back to the campaign's CURRENT both-lane rate", () => {
    const r = resolveRowRate(undefined, bothFallback);
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate: r, dealKey: "a" }),
    ]);
    // $25 base + $40 bonus + $120 CPM.
    expect(n(agg.totalPay)).toBe(185);
  });

  it("a both-lane SNAPSHOT pays both even if the campaign later drops a lane", () => {
    const singleLaneFallback: FallbackRate = {
      ...bothFallback,
      viewBonuses: [],
      cpmRatePerUnit: null,
    };
    const r = resolveRowRate(
      {
        paymentPerVideoSnapshot: new Prisma.Decimal(25),
        basePayMinViewsSnapshot: 1000,
        viewBonusesSnapshot: [{ views: 50000, bonus: 40 }],
        viewBonusModeSnapshot: "ADD",
        cpmRateSnapshot: new Prisma.Decimal(2),
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: null,
        cpmTiersSnapshot: null,
        cpmModeSnapshot: "ADD",
        cpmMinViewsSnapshot: null,
        tierEvaluationModeSnapshot: "PER_VIDEO",
      },
      singleLaneFallback,
    );
    const agg = computeAggregatePay([
      video({ bestViews: 60000, rate: r, dealKey: "a" }),
    ]);
    expect(n(agg.totalPay)).toBe(185);
  });
});
