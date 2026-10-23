/**
 * Boosted vs normal posting vs campaign — the three gates must agree.
 *
 * `resolvePublishRouting` is the server backstop (never throws).
 * `evaluatePremiumRailOffer` is the composer (never offers a silent downgrade).
 * They must agree on every (plan, opt-in, campaign) triple.
 */
import { describe, expect, it } from "vitest";

import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CAMPAIGN_NOT_BOOSTED_DETAIL,
  PREMIUM_RAIL_CREDIT_COST,
  premiumApproveCredits,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import {
  isExternalHandoffPlan,
  PREMIUM_RAIL_OPT_IN_DEFAULT,
  resolvePublishRouting,
} from "@/lib/plan/publish-routing";
import { PLAN_TIERS, type PlanTier } from "@/lib/plan-tiers";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 50,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

describe("the default stamp is OFF — the campaign still owns the rail", () => {
  it("the routing default is OFF — a leftover false is only a stamp", () => {
    expect(PREMIUM_RAIL_OPT_IN_DEFAULT).toBe(false);
  });

  // ⚠️ 2026-08-29 — `PREMIUM_RAIL_OPT_IN_DEFAULT` IS NO LONGER WHAT A BOOSTED
  // DEAL SENDS. It is `false`, and on a boosted deal an explicit `false` now
  // means "the creator chose the API rail". The absence of a choice is what
  // follows the campaign, so that is what this asserts. See the constant's own
  // docblock: a surface that types it as a boosted deal's initial toggle state
  // would opt every post out of the rail the deal is billed $25/month for.
  it.each(PLAN_TIERS)("%s + NO choice + boosted posts normally (boosted retired 2026-10-21)", (plan) => {
    // SPEC CHANGE 2026-10-21: boosted posting ended, so a BOOSTED deal routes
    // to the normal API rail whatever the post or folder says.
    expect(
      resolvePublishRouting({
        plan,
        premiumRail: undefined,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it.each(PLAN_TIERS)("%s + an EXPLICIT opt-out posts normally, for free", (plan) => {
    expect(
      resolvePublishRouting({
        plan,
        premiumRail: false,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });
});

describe("campaign owns the rail — no crossover", () => {
  it("opt-in on a NORMAL campaign never hands off, even for MAX with a live Sheet", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("opt-in on a BOOSTED campaign hands off for NO plan (boosted retired 2026-10-21)", () => {
    // SPEC CHANGE 2026-10-21: boosted posting ended, so a BOOSTED deal routes
    // to the normal API rail whatever the post or folder says.
    for (const plan of PLAN_TIERS) {
      const routed = resolvePublishRouting({
        plan,
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: true,
      });
      expect(routed).toBe("AUTO_PUBLISH");
    }
  });

  it("the composer names the fix when the campaign is not boosted", () => {
    const offer = evaluatePremiumRailOffer(gate(), 1, false);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked?.reason).toBe("CAMPAIGN_NOT_BOOSTED");
    expect(offer.blocked?.detail).toBe(PREMIUM_RAIL_CAMPAIGN_NOT_BOOSTED_DETAIL);
  });

  it("CAMPAIGN_NOT_BOOSTED outranks a short balance — boosting is the first fix", () => {
    const offer = evaluatePremiumRailOffer(gate({ balanceCredits: 0 }), 3, false);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked?.reason).toBe("CAMPAIGN_NOT_BOOSTED");
    expect(offer.shortfallCredits).toBe(0);
  });
});

describe("approve is the charge moment on a boosted post", () => {
  it("floors at one platform and scales with the target count", () => {
    expect(premiumApproveCredits(0)).toBe(PREMIUM_RAIL_CREDIT_COST);
    expect(premiumApproveCredits(1)).toBe(PREMIUM_RAIL_CREDIT_COST);
    expect(premiumApproveCredits(3)).toBe(PREMIUM_RAIL_CREDIT_COST * 3);
  });

  it("a normal-campaign opt-in is not a charge — routing already downgraded it", () => {
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
        campaignBoosted: false,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });
});

describe("composer hide vs server downgrade stay aligned", () => {
  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s: composer hides AND server downgrades",
    (plan: PlanTier) => {
      const offer = evaluatePremiumRailOffer(
        gate({ plan, planEligible: isExternalHandoffPlan(plan) }),
        1,
        true,
      );
      expect(offer.offered).toBe(false);
      expect(
        resolvePublishRouting({
          plan,
          premiumRail: true,
          premiumRailAvailable: true,
          campaignBoosted: true,
        }),
      ).toBe("AUTO_PUBLISH");
    },
  );

  it("Sheet down: composer hides AND server downgrades, even on a boosted MAX campaign", () => {
    expect(evaluatePremiumRailOffer(gate({ railAvailable: false }), 1, true)).toEqual({
      offered: false,
      reason: "RAIL_UNAVAILABLE",
    });
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        premiumRailAvailable: false,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });
});
