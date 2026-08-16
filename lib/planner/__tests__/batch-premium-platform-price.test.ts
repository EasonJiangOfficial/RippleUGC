/**
 * ⛔ M2 — THE BATCH QUOTED THE 1-PLATFORM FLOOR AND THE LEDGER CHARGED PER
 *    PLATFORM.  ⛔ M3 — AND IT NEVER ASKED WHETHER THE CAMPAIGN WAS BOOSTED.
 *
 * `PREMIUM_POST` is 0.5 credits PER PLATFORM TARGET at rate version 3
 * (lib/credits/rates.ts). `evaluatePremiumRailOffer` is the function that
 * multiplies the unit price out — and `evaluateBatchPremium` called it with the
 * gate ALONE, taking both of its defaults:
 *
 *   · `platformCount = 1`   → 20 rows × 3 platforms quoted at 10 credits and
 *                             charged 30. The creator sees a third of the bill.
 *   · `campaignBoosted = true` → an entitlement DEFAULTED ON. Mark premium on a
 *                             NORMAL campaign, get shown a price, and every row
 *                             silently downgrades to the free API rail
 *                             (`lib/scheduling/destination.ts` logs one warn).
 *
 * Neither default is safe, and neither has an honest value, so both arguments
 * are REQUIRED — the missing argument was the bug, and a required parameter is
 * the only guard that a fifth caller cannot forget.
 *
 * `platformCount: null` is the third real answer: a PLAN batch mints TARGETLESS
 * rows, so its platforms are genuinely not chosen yet. That quotes a FLOOR
 * ("from N credits — 0.5 per platform"), never a total it cannot promise.
 */
import { describe, it, expect } from "vitest";

import { PREMIUM_RAIL_CREDIT_COST } from "@/lib/plan/premium-rail";
import type { PremiumRailGate } from "@/lib/plan/premium-rail";
import { batchPremiumCostNote, evaluateBatchPremium } from "../batch-plan";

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

/** The offered branch, narrowed. */
function offered(o: ReturnType<typeof evaluateBatchPremium>) {
  if (!o.offered) throw new Error(`expected an offer, got ${o.reason}`);
  return o;
}

describe("⛔ M2 — the batch total is priced PER PLATFORM, not at the 1-platform floor", () => {
  it("20 posts across 3 platforms costs 30 credits, not 10", () => {
    const o = offered(evaluateBatchPremium(gate(), 20, 3, true));

    expect(
      o.totalCredits,
      "the quote took evaluatePremiumRailOffer's platformCount=1 default while the " +
        "ledger charges 0.5 PER PLATFORM — the creator is shown a third of the bill",
    ).toBe(30);
    expect(o.perPostCredits).toBe(1.5);
    expect(o.premiumCount).toBe(20);
  });

  it("de-selecting platforms lowers the quote — the whole point of rate table v3", () => {
    expect(offered(evaluateBatchPremium(gate(), 20, 1, true)).totalCredits).toBe(10);
    expect(offered(evaluateBatchPremium(gate(), 20, 4, true)).totalCredits).toBe(40);
  });

  it("refuses a batch the creator cannot afford AT THE REAL PLATFORM COUNT", () => {
    // 20 × 3 platforms = 30 credits against a 12-credit balance. At the old
    // 1-platform floor this quoted 10 and passed — the creator was waved
    // through and then refused row by row.
    const o = offered(evaluateBatchPremium(gate({ balanceCredits: 12 }), 20, 3, true));

    expect(o.blocked?.reason).toBe("INSUFFICIENT_CREDITS");
    expect(o.shortfallCredits).toBe(18);
  });

  it("a PLAN batch (targetless rows, platformCount null) quotes a FLOOR, never a total", () => {
    const o = offered(evaluateBatchPremium(gate(), 20, null, true));

    // The floor is the 1-platform price — honest only because the sentence says so.
    expect(o.totalCredits).toBe(10);
    expect(o.platformCount).toBeNull();
    const note = batchPremiumCostNote(o);
    expect(note).toContain("per platform");
    // "from 10 credits" — the hedge, not the "from a real device" in the copy.
    expect(note).toContain("from 10 credits");
    expect(note).not.toContain("in total");
  });

  it("a known platform count quotes a firm total with no hedge", () => {
    const note = batchPremiumCostNote(offered(evaluateBatchPremium(gate(), 4, 2, true)));
    expect(note).toContain("4 credits in total");
    expect(note).not.toContain("per platform");
  });
});

describe("⛔ M3 — an un-boosted campaign blocks the batch instead of silently downgrading", () => {
  it("campaignBoosted:false blocks with CAMPAIGN_NOT_BOOSTED", () => {
    const o = offered(evaluateBatchPremium(gate(), 20, 3, false));

    expect(
      o.blocked?.reason,
      "evaluateBatchPremium only ever forwarded ACCOUNT_FROZEN, so the single-post " +
        "predicate's CAMPAIGN_NOT_BOOSTED was computed and then dropped on the floor",
    ).toBe("CAMPAIGN_NOT_BOOSTED");
  });

  it("the campaign outranks the balance — 'top up' is the wrong instruction", () => {
    const o = offered(evaluateBatchPremium(gate({ balanceCredits: 0 }), 20, 3, false));
    expect(o.blocked?.reason).toBe("CAMPAIGN_NOT_BOOSTED");
  });

  it("still forwards ACCOUNT_FROZEN, which this must not have regressed", () => {
    const o = offered(
      evaluateBatchPremium(gate({ accountStatus: "FROZEN" }), 20, 3, true),
    );
    expect(o.blocked?.reason).toBe("ACCOUNT_FROZEN");
  });

  it("a boosted campaign with a balance is offered clean", () => {
    const o = offered(evaluateBatchPremium(gate(), 20, 3, true));
    expect(o.blocked).toBeNull();
  });

  it("an UNMARKED batch on a normal campaign stays free — the gate is for premium rows", () => {
    const o = offered(evaluateBatchPremium(gate(), 0, 3, false));
    expect(o.blocked).toBeNull();
    expect(o.totalCredits).toBe(0);
  });
});
