/**
 * NORMAL vs BOOSTED campaigns — the inclusion counts, the price, and the
 * arithmetic that makes the ladder work (lib/plan/boosted-campaigns.ts).
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Campaigns were the owner's second-largest cost line and, until 2026-08-08,
 * the only completely unmetered one: EVERY campaign was implicitly run on the
 * partner's phone farm at $25/month, with no counter and no charge anywhere in
 * the product. 195 exist in production and two creators run EIGHT apiece — $200
 * a month of partner cost against a $49 subscription.
 *
 * The fix is structural rather than a cap, and the tests below are written to
 * fail if any part of it is undone:
 *   1. the two kinds exist and NORMAL is the default (the migration writes no
 *      rows, so all 195 land on the free side);
 *   2. PRO includes 1 and MAX includes 3 — real money, subtracted before the
 *      credits in the margin arithmetic;
 *   3. an extra one costs 50 credits, NOT 25, because 25 would be break-even;
 *   4. LITE can never have one, whatever it buys.
 */
import { describe, it, expect } from "vitest";

import {
  BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_MARGIN_CENTS,
  BOOSTED_CAMPAIGN_WHERE,
  CAMPAIGN_FULFILMENT,
  INCLUDED_BOOSTED_CAMPAIGNS,
  boostedCampaignEntitlement,
  boostedCampaignUsage,
  includedBoostedCampaigns,
} from "@/lib/plan/boosted-campaigns";
import { CREDIT_CENTS } from "@/lib/credits/cash-value";
import { priceCredits } from "@/lib/credits/rates";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

describe("the two kinds of campaign", () => {
  it("is exactly NORMAL and BOOSTED", () => {
    expect(Object.keys(CAMPAIGN_FULFILMENT).sort()).toEqual(["BOOSTED", "NORMAL"]);
  });

  it("the COUNTING predicate selects BOOSTED only, live only, and OWN only", () => {
    // Each condition costs money if it is wrong. Counting NORMAL rows would
    // bill a customer for free campaigns; counting archived ones would bill for
    // campaigns assumed torn down at the partner; counting joined brand
    // replicas would bill a creator for somebody else's program.
    expect(BOOSTED_CAMPAIGN_WHERE).toEqual({
      fulfilment: "BOOSTED",
      archivedAt: null,
      masterCampaignId: null,
    });
    expect(Object.isFrozen(BOOSTED_CAMPAIGN_WHERE)).toBe(true);
  });

  it("the admin roll-up is the ONE live reader, and it uses that fragment", async () => {
    // There is deliberately no per-user count helper (see the module). What must
    // hold is that the fleet-wide query and any future per-user one are measured
    // over the SAME population — which is what spreading one frozen fragment
    // buys. Asserted against the route's source rather than mocked, because the
    // failure being guarded is somebody hand-writing the predicate again.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(
      fileURLToPath(
        new URL("../../../app/api/admin/usage/route.ts", import.meta.url),
      ),
      "utf8",
    ).replace(/\/\/.*$/gm, "");
    expect(src).toMatch(/where:\s*\{\s*\.\.\.BOOSTED_CAMPAIGN_WHERE\s*\}/);
    expect(src).not.toMatch(/fulfilment:\s*"BOOSTED"/);
  });
});

describe("what each plan includes (owner, 2026-08-08)", () => {
  it("PRO includes 1 and MAX includes 3", () => {
    expect(INCLUDED_BOOSTED_CAMPAIGNS.PRO).toBe(1);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.MAX).toBe(3);
  });

  it("LITE, FREE and ADMIN include NONE", () => {
    expect(INCLUDED_BOOSTED_CAMPAIGNS.LITE).toBe(0);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.FREE).toBe(0);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.ADMIN).toBe(0);
  });

  it("covers EVERY tier — a new plan cannot default to an unbudgeted number", () => {
    // Derived from the tree, so adding a tier to PLAN_TIERS without deciding its
    // inclusion fails here instead of rendering NaN on a dashboard.
    for (const tier of PLAN_TIERS) {
      expect(Number.isInteger(INCLUDED_BOOSTED_CAMPAIGNS[tier]), tier).toBe(true);
      expect(INCLUDED_BOOSTED_CAMPAIGNS[tier], tier).toBeGreaterThanOrEqual(0);
    }
    expect(Object.keys(INCLUDED_BOOSTED_CAMPAIGNS).sort()).toEqual([...PLAN_TIERS].sort());
  });

  it("resolves through the ULTRA tombstone, like every other plan lookup", () => {
    // A residual ULTRA row narrows to MAX (lib/plan-tiers.ts), so it must get
    // MAX's inclusion rather than crash a Record lookup.
    expect(includedBoostedCampaigns("ULTRA")).toBe(INCLUDED_BOOSTED_CAMPAIGNS.MAX);
  });
});

describe("⚠️ 50 CREDITS AND NOT 25 — the most load-bearing number here", () => {
  it("an extra boosted campaign costs 50 credits per month", () => {
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBe(50);
    // Read from the versioned rate table, never re-typed — so the price a
    // customer is quoted and the price a future charge debits are one number.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBe(priceCredits("BOOSTED_CAMPAIGN"));
  });

  it("costs Ripple $25/month and therefore RETURNS $25/month", () => {
    expect(BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH).toBe(2500);
    expect(BOOSTED_CAMPAIGN_MARGIN_CENTS).toBe(2500);
    expect(BOOSTED_CAMPAIGN_MARGIN_CENTS).toBeGreaterThan(0);
  });

  it("at 25 credits it would be BREAK-EVEN, and the worst thing a credit can buy", () => {
    // Credits are FUNGIBLE, which is why the comparison that matters is margin
    // PER CREDIT and not margin per action. At 25 a boost would return $0 per
    // credit while an edit returns $0.125 and a premium post $0.40 — pricing the
    // thing the owner most wants sold at zero margin. At 50 it returns $0.50,
    // the best rate in the table.
    const perCredit = (chargedCredits: number, costCents: number) =>
      (chargedCredits * CREDIT_CENTS - costCents) / chargedCredits;

    const boost = perCredit(
      BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
    );
    const edit = perCredit(priceCredits("EDIT"), 350);
    const premiumPost = perCredit(priceCredits("PREMIUM_POST"), 120);

    expect(boost).toBe(50);
    expect(premiumPost).toBe(40);
    expect(edit).toBe(12.5);
    expect(boost).toBeGreaterThan(premiumPost);
    expect(premiumPost).toBeGreaterThan(edit);
    // …and what 25 would have been.
    expect(perCredit(25, BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH)).toBe(0);
  });
});

describe("entitlement — who may run a boosted campaign at all", () => {
  it("PRO and MAX get their inclusion, plus anything they buy", () => {
    expect(boostedCampaignEntitlement("PRO")).toBe(1);
    expect(boostedCampaignEntitlement("MAX")).toBe(3);
    expect(boostedCampaignEntitlement("PRO", 4)).toBe(5);
    expect(boostedCampaignEntitlement("MAX", 2)).toBe(5);
  });

  it("⛔ a plan with no premium rail gets ZERO, whatever it bought", () => {
    // The fail-safe direction: it can only ever REFUSE a boost, and a boost that
    // should not exist costs the owner $25/month forever. LITE also has no
    // credits to buy one with, so this is belt and braces.
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      expect(boostedCampaignEntitlement(plan), plan).toBe(0);
      expect(boostedCampaignEntitlement(plan, 99), plan).toBe(0);
    }
  });

  it("a negative add-on count cannot subtract from the inclusion", () => {
    expect(boostedCampaignEntitlement("MAX", -10)).toBe(3);
  });
});

describe("usage — REPORTING, never a gate", () => {
  it("a PRO creator inside their inclusion has no overage and costs nothing extra", () => {
    const u = boostedCampaignUsage("PRO", 1);
    expect(u).toMatchObject({
      activeCount: 1,
      entitledCount: 1,
      overageCount: 0,
      unbilledCostCents: 0,
      overEntitled: false,
      premiumRailEligible: true,
    });
  });

  it("counts the OVERAGE and what it costs Ripple — the leak, made visible", () => {
    // The two production customers, as they would look once boosted: eight
    // campaigns on a plan that includes one is $175/month of unbilled cost.
    const u = boostedCampaignUsage("PRO", 8);
    expect(u.overageCount).toBe(7);
    expect(u.unbilledCostCents).toBe(7 * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH);
    expect(u.unbilledCostCents).toBe(17_500);
    expect(u.overEntitled).toBe(true);
  });

  it("never reports a NEGATIVE overage for an under-used inclusion", () => {
    const u = boostedCampaignUsage("MAX", 0);
    expect(u.overageCount).toBe(0);
    expect(u.unbilledCostCents).toBe(0);
  });

  it("an INELIGIBLE plan's every boosted campaign is overage", () => {
    // Only reachable through an operator action today, and it must show up as
    // pure cost rather than quietly resolving to "fine".
    const u = boostedCampaignUsage("LITE", 2);
    expect(u.entitledCount).toBe(0);
    expect(u.overageCount).toBe(2);
    expect(u.premiumRailEligible).toBe(false);
  });
});

describe("⛳ THE LADDER'S ARITHMETIC — bundled campaigns are cost, not decoration", () => {
  it("the included campaigns are what the plan price carries before a credit is spent", () => {
    // This is the subtraction that appears FIRST in the margin derivation on
    // MONTHLY_CREDIT_ALLOTMENT (lib/credits/plans.ts). Encoded here so the
    // inclusion count and the arithmetic can never drift apart.
    const bundled = (tier: "PRO" | "MAX") =>
      (INCLUDED_BOOSTED_CAMPAIGNS[tier] * BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH) / 100;
    expect(bundled("PRO")).toBe(25);
    expect(bundled("MAX")).toBe(75);

    // Worst case: every credit spent on editing at $0.875 (4 credits buys an
    // edit that pays a human $3.50).
    const editCostPerCredit = 350 / (priceCredits("EDIT") * CREDIT_CENTS);
    const floor = (tier: "pro" | "max", TIER: "PRO" | "MAX") =>
      MONTHLY_LIST_PRICE[tier] -
      bundled(TIER) -
      MONTHLY_CREDIT_ALLOTMENT[TIER] * editCostPerCredit;

    expect(floor("pro", "PRO")).toBe(45.25);
    expect(floor("max", "MAX")).toBe(107.75);
    expect(Math.round((floor("pro", "PRO") / MONTHLY_LIST_PRICE.pro) * 100)).toBe(30);
    expect(Math.round((floor("max", "MAX") / MONTHLY_LIST_PRICE.max) * 100)).toBe(31);
  });

  it("un-bundling PRO's campaign would move its floor by ~17 points", () => {
    // Stated as arithmetic rather than prose so "just make it an add-on" is a
    // decision somebody has to argue with a number, in either direction.
    const withBundle = 45.25;
    const withoutBundle = withBundle + 25;
    expect(Math.round((withoutBundle / MONTHLY_LIST_PRICE.pro) * 100)).toBe(47);
  });
});
