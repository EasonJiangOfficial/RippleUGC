/**
 * Batch posting vs single posting, including on boosted campaigns.
 *
 * The batch quote must never disagree with N copies of the single-post quote
 * on the same campaign. A normal campaign must not be shown a payable premium
 * batch. A zero-mark batch on a normal campaign stays free.
 */
import { describe, expect, it } from "vitest";

import { batchPremiumCostNote, batchPremiumLabel, evaluateBatchPremium } from "@/lib/planner/batch-plan";
import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
  premiumRailCostNote,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

function offeredBatch(...args: Parameters<typeof evaluateBatchPremium>) {
  const o = evaluateBatchPremium(...args);
  if (!o.offered) throw new Error(`expected offer, got ${o.reason}`);
  return o;
}

function offeredSingle(...args: Parameters<typeof evaluatePremiumRailOffer>) {
  const o = evaluatePremiumRailOffer(...args);
  if (!o.offered) throw new Error(`expected offer, got ${o.reason}`);
  return o;
}

describe("one row in a batch equals one single post", () => {
  it("1 premium row × 3 platforms matches the single-post 3-platform price", () => {
    const single = offeredSingle(gate(), 3, true);
    const batch = offeredBatch(gate(), 1, 3, true);
    expect(batch.perPostCredits).toBe(single.requiredCredits);
    expect(batch.totalCredits).toBe(single.requiredCredits);
  });

  it("20 premium rows × 3 platforms is 20 × the single-post 3-platform price", () => {
    const single = offeredSingle(gate(), 3, true);
    const batch = offeredBatch(gate(), 20, 3, true);
    expect(batch.totalCredits).toBe(single.requiredCredits * 20);
    expect(batch.totalCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 3 * 20);
  });

  it("the batch must not re-multiply a price the single predicate already scaled", () => {
    const batch = offeredBatch(gate(), 4, 2, true);
    expect(batch.perPostCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 2);
    expect(batch.totalCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 2 * 4);
  });
});

describe("batch on a NORMAL campaign", () => {
  it("marked premium rows are blocked CAMPAIGN_NOT_BOOSTED", () => {
    const batch = offeredBatch(gate(), 20, 3, false);
    expect(batch.blocked?.reason).toBe("CAMPAIGN_NOT_BOOSTED");
    expect(batchPremiumCostNote(batch)).toBeNull();
  });

  it("an unmarked batch on a normal campaign stays free and clickable", () => {
    const batch = offeredBatch(gate(), 0, 3, false);
    expect(batch.blocked).toBeNull();
    expect(batch.totalCredits).toBe(0);
    expect(batchPremiumCostNote(batch)).toBeNull();
  });

  it("server routing still downgrades every marked row on a normal campaign", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });
});

describe("batch on a BOOSTED campaign", () => {
  it("a funded batch is offered and quotes the platform-scaled total", () => {
    const batch = offeredBatch(gate(), 6, 2, true);
    expect(batch.blocked).toBeNull();
    expect(batch.totalCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 2 * 6);
    expect(batchPremiumCostNote(batch)).toMatch(/credit/);
  });

  it("a short balance on N rows uses the batch shortfall, not the 1-row shortfall", () => {
    const batch = offeredBatch(gate({ balanceCredits: 2 }), 20, 3, true);
    expect(batch.blocked?.reason).toBe("INSUFFICIENT_CREDITS");
    expect(batch.shortfallCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 3 * 20 - 2);
    expect(batch.blocked?.detail).toMatch(/20 premium posts cost/);
  });

  it("ACCOUNT_FROZEN forwards from the single predicate at any N", () => {
    const batch = offeredBatch(gate({ accountStatus: "FROZEN" }), 8, 2, true);
    expect(batch.blocked?.reason).toBe("ACCOUNT_FROZEN");
  });

  it("unknown platform count quotes the 1-platform floor, never a fake total", () => {
    const batch = offeredBatch(gate(), 10, null, true);
    expect(batch.platformCount).toBeNull();
    expect(batch.perPostCredits).toBe(PREMIUM_RAIL_CREDIT_COST);
    expect(batch.totalCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 10);
  });
});

describe("labels do not lie about quantity", () => {
  it("batch label is not the single-post 'this one' sentence", () => {
    expect(batchPremiumLabel(1)).not.toMatch(/this one/i);
    expect(batchPremiumLabel(6)).toMatch(/all 6/);
  });

  it("a blocked batch does not also render a cost note (no stacked totals)", () => {
    const blocked = offeredBatch(gate({ balanceCredits: 0 }), 5, 2, true);
    expect(blocked.blocked).not.toBeNull();
    expect(batchPremiumCostNote(blocked)).toBeNull();
    const single = offeredSingle(gate(), 2, true);
    expect(premiumRailCostNote(single)).not.toBeNull();
  });
});
