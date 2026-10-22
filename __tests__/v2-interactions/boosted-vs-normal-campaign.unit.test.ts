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
  BOOSTED_CAMPAIGN_CEILING,
  INCLUDED_BOOSTED_CAMPAIGNS,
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

  // RE-EXPRESSED 2026-08-26 (the joined-replica half was INVERTED: a joined
  // UGC Deal is billed as a boost, so it is admin-controlled), and the ARCHIVED
  // half MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-07). It used to
  // expect CREATOR_CONNECTED; archiving is a CREATOR action that leaves
  // `fulfilment` BOOSTED, so it was a one-click handover of the partner's
  // handles. `fulfilment` is the only thing this predicate reads now.
  it("an ARCHIVED boosted row is STILL admin-controlled", () => {
    expect(
      campaignConnectMode({
        fulfilment: "BOOSTED",
        archivedAt: new Date("2026-08-01"),
      }),
    ).toBe(CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED);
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
  it("a boosted MAX campaign that opts in stays on the API rail too (retired 2026-10-21), like a normal one", () => {
    // SPEC CHANGE 2026-10-21: boosted posting ended, so a BOOSTED deal routes
    // to the normal API rail whatever the post or folder says.
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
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

  it("PRO's first boost is free; the next one costs the recurring extra", () => {
    const first = quoteCampaignBoost("PRO", 0);
    const second = quoteCampaignBoost("PRO", 1);
    expect(first.withinInclusion).toBe(true);
    expect(first.chargeCredits).toBe(0);
    expect(second.withinInclusion).toBe(false);
    expect(second.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(second.recurringCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
  });

  it("MAX is 3 INCLUDED and NO CEILING — never refused, but priced past the 3rd", () => {
    // Owner, 2026-09-01, verbatim: *"for the max bounds I mean 3 boosted ugc
    // deals are included in the subscription, and the user can spend credits
    // to do new ones for unlimited amount after that theres no cap of how many
    // they can pay for"*.
    //
    // ⛔ THIS ASSERTED BOTH NUMBERS WERE `Infinity`. That made every MAX boost
    // free and unbounded — no debit ever fired and the $25/month partner cost
    // had no ceiling. The INCLUSION is finite; only the CEILING is not.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.MAX).toBe(3);
    expect(BOOSTED_CAMPAIGN_CEILING.MAX).toBe(Infinity);
    for (const n of [0, 1, 2]) {
      const q = quoteCampaignBoost("MAX", n);
      expect(q.chargeCredits, `${n}`).toBe(0);
      expect(q.upgradeRequired, `${n}`).toBe(false);
    }
    for (const n of [3, 50]) {
      const q = quoteCampaignBoost("MAX", n);
      expect(q.chargeCredits, `${n}`).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
      // No ceiling means no upgrade prompt, at any roster size.
      expect(q.upgradeRequired, `${n}`).toBe(false);
    }
  });

  it("⛳ PRO's CEILING IS 3 — the 4th is an upgrade, never a price", () => {
    // Owner, 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. 1 free, 2 sold, then Max.
    expect(BOOSTED_CAMPAIGN_CEILING.PRO).toBe(3);
    expect(quoteCampaignBoost("PRO", 1).chargeCredits).toBe(
      BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
    );
    expect(quoteCampaignBoost("PRO", 2).chargeCredits).toBe(
      BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
    );
    const fourth = quoteCampaignBoost("PRO", 3);
    expect(fourth.upgradeRequired).toBe(true);
    expect(fourth.chargeCredits).toBe(0);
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
