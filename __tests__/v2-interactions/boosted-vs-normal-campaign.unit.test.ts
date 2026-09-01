/**
 * Boosted campaign vs normal campaign — the campaign owns the rail.
 *
 * Owner, 2026-08-15: a boosted campaign only boost-posts; a normal campaign
 * only normal-posts. No crossover. These tests compose the public predicates
 * that every surface must agree on: fulfilment, connect mode, quote, and
 * publish routing.
 */
import { describe, expect, it } from "vitest";

import {
  CAMPAIGN_CONNECT_MODE,
  campaignConnectMode,
  isAdminControlledConnect,
} from "@/lib/connected-account/admin-connect-policy";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST,
  CAMPAIGN_FULFILMENT,
  formatIncludedCount,
  INCLUDED_BOOSTED_CAMPAIGNS,
  includedCountForWire,
  isUnlimitedIncluded,
  quoteCampaignBoost,
  splitBoostedCampaignRoster,
} from "@/lib/plan/boosted-campaigns";
import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import {
  isExternalHandoffPlan,
  resolvePublishRouting,
} from "@/lib/plan/publish-routing";
import { PLAN_TIERS } from "@/lib/plan-tiers";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 200,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

describe("fulfilment is a closed two-value set", () => {
  it("NORMAL and BOOSTED are the only fulfilment values", () => {
    expect(Object.values(CAMPAIGN_FULFILMENT).sort()).toEqual(["BOOSTED", "NORMAL"]);
  });

  it("a NORMAL campaign is creator-connected; a BOOSTED campaign is admin-controlled", () => {
    expect(campaignConnectMode({ fulfilment: "NORMAL" })).toBe(
      CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
    );
    expect(campaignConnectMode({ fulfilment: "BOOSTED" })).toBe(
      CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED,
    );
  });

  // RE-EXPRESSED 2026-08-26. The joined-replica half of this is INVERTED, not
  // dropped: a joined UGC Deal can be boosted now and is billed as a boost, so
  // it must also be admin-controlled. Archived is unchanged.
  it("an ARCHIVED boosted row falls back to creator-connected", () => {
    expect(
      campaignConnectMode({
        fulfilment: "BOOSTED",
        archivedAt: new Date("2026-08-01"),
      }),
    ).toBe(CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED);
  });

  it("a JOINED boosted row IS admin-controlled, because it is billed as one", () => {
    expect(
      campaignConnectMode({
        fulfilment: "BOOSTED",
        masterCampaignId: "master-1",
      }),
    ).toBe(CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED);
  });

  it("garbage / missing fulfilment is NEVER admin-controlled", () => {
    for (const row of [
      null,
      undefined,
      {},
      { fulfilment: null },
      { fulfilment: "" },
      { fulfilment: "boosted" },
      { fulfilment: "PREMIUM" },
    ]) {
      expect(isAdminControlledConnect(row)).toBe(false);
    }
  });
});

describe("boosted vs normal — posting rail agreement", () => {
  it("a boosted MAX campaign that opts in hands off; a normal one silently stays on the API rail", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("the composer blocks premium on a normal campaign instead of hiding the control", () => {
    const offer = evaluatePremiumRailOffer(gate(), 2, false);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked?.reason).toBe("CAMPAIGN_NOT_BOOSTED");
  });

  it("the composer offers premium on a boosted campaign when the creator can pay", () => {
    const offer = evaluatePremiumRailOffer(gate(), 2, true);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked).toBeNull();
    expect(offer.requiredCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 2);
  });

  it("LITE never reaches the partner rail, even on a campaign marked boosted", () => {
    expect(isExternalHandoffPlan("LITE")).toBe(false);
    expect(
      resolvePublishRouting({
        plan: "LITE",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
    expect(evaluatePremiumRailOffer(gate({ plan: "LITE", planEligible: false }), 1, true)).toEqual(
      { offered: false, reason: "PLAN_INELIGIBLE" },
    );
  });
});

describe("boosted vs normal — money", () => {
  it.each(PLAN_TIERS)("%s: quote.eligible matches isExternalHandoffPlan", (plan) => {
    expect(quoteCampaignBoost(plan, 0).eligible).toBe(isExternalHandoffPlan(plan));
  });

  it("PRO's first THREE are free, and the fourth is an upgrade — never a price", () => {
    // ⬅️ INVERTED 2026-08-31. Owner, verbatim: *"For Pro Yeah limited to three
    // boosted campaigns. Once they meet the three, then obviously make them
    // upgrade to max, which is unlimited boosted campaigns."*
    //
    // USED TO ASSERT: PRO included exactly ONE, and the SECOND boost was a
    // SALE — `withinInclusion: false` with `chargeCredits` and
    // `recurringCredits` both BOOSTED_CAMPAIGN_CREDITS_PER_MONTH. There is no
    // paid extra any more: past the inclusion the quote says `upgradeRequired`
    // and prices NOTHING, because a credit top-up cannot unblock this creator.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.PRO).toBe(3);
    for (const taken of [0, 1, 2]) {
      const q = quoteCampaignBoost("PRO", taken);
      expect(q.withinInclusion, `taken=${taken}`).toBe(true);
      expect(q.upgradeRequired, `taken=${taken}`).toBe(false);
      expect(q.chargeCredits, `taken=${taken}`).toBe(0);
    }

    const fourth = quoteCampaignBoost("PRO", 3);
    expect(fourth.withinInclusion).toBe(false);
    expect(fourth.upgradeRequired).toBe(true);
    expect(fourth.chargeCredits).toBe(0);
    expect(fourth.recurringCredits).toBe(0);
  });

  it("MAX is UNLIMITED — no slot is ever the paid one, and the wire says `null`", () => {
    // ⬅️ INVERTED 2026-08-31 (same ruling: *"upgrade to max, which is
    // unlimited boosted campaigns"*). USED TO ASSERT: `INCLUDED.MAX === 3`
    // and that the 4th MAX boost cost BOOSTED_CAMPAIGN_CREDITS_PER_MONTH.
    // `Infinity` does not survive JSON, so the three wire helpers are asserted
    // here too — a client doing `?? 0` would show a MAX subscriber zero.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.MAX).toBe(Infinity);
    expect(isUnlimitedIncluded(INCLUDED_BOOSTED_CAMPAIGNS.MAX)).toBe(true);
    expect(includedCountForWire(INCLUDED_BOOSTED_CAMPAIGNS.MAX)).toBeNull();
    expect(formatIncludedCount(INCLUDED_BOOSTED_CAMPAIGNS.MAX)).toBe("Unlimited");
    for (const taken of [2, 3, 50]) {
      const q = quoteCampaignBoost("MAX", taken);
      expect(q.withinInclusion, `taken=${taken}`).toBe(true);
      expect(q.upgradeRequired, `taken=${taken}`).toBe(false);
      expect(q.chargeCredits, `taken=${taken}`).toBe(0);
    }
  });

  it("LITE / FREE / ADMIN are quoted 0 and ineligible — they cannot buy a boost", () => {
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      const q = quoteCampaignBoost(plan, 0);
      expect(q.eligible).toBe(false);
      expect(q.chargeCredits).toBe(0);
      expect(q.entitledCount).toBe(0);
    }
  });

  it("un-boost refunds nothing — that is a written policy, not an omission", () => {
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });

  it("a sticky paid campaign never steals a free slot from a never-charged sibling", () => {
    const roster = splitBoostedCampaignRoster(
      "PRO",
      [
        { id: "paid-old", boostedAt: new Date("2026-01-01") },
        { id: "new-free", boostedAt: new Date("2026-08-01") },
      ],
      0,
      true,
      new Set(["paid-old"]),
    );
    expect(roster.included.map((c) => c.id)).toEqual(["new-free"]);
    expect(roster.chargeable.map((c) => c.id)).toEqual(["paid-old"]);
    expect(roster.periodCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
  });
});
