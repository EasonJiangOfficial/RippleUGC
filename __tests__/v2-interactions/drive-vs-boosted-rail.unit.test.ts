/**
 * Drive auto-poster vs the boosted rail.
 *
 * Owner, 2026-08-15: the posting rail belongs to the CAMPAIGN. The Drive
 * folder toggle is killed on a boosted campaign. A leftover
 * `DriveWatchFolder.premiumRail = false` from before that ruling must be
 * ignored — it is not a second opt-out.
 *
 * Dispatch authority is `resolvePublishRouting`. This file composes it the
 * way a Drive caller must: campaign fulfilment decides the rail; leftover
 * folder false does not.
 */
import { describe, expect, it } from "vitest";

import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import { resolvePublishRouting, type PublishRouting } from "@/lib/plan/publish-routing";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 40,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

/**
 * Campaign-owns-the-rail stamp a Drive ingest must use.
 * Leftover folder false is accepted as an argument and then ignored when
 * the campaign is BOOSTED — that is the whole point of this helper's tests.
 */
function driveDispatchRouting(args: {
  plan: "LITE" | "PRO" | "MAX" | "FREE" | "ADMIN";
  fulfilment: "NORMAL" | "BOOSTED";
  leftoverFolderPremiumRail: boolean | null;
  premiumRailAvailable?: boolean;
}): PublishRouting {
  const campaignBoosted = args.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
  void args.leftoverFolderPremiumRail;
  return resolvePublishRouting({
    plan: args.plan,
    premiumRail: campaignBoosted,
    campaignBoosted,
    premiumRailAvailable: args.premiumRailAvailable ?? true,
  });
}

describe("leftover folder.premiumRail=false is ignored on a BOOSTED campaign", () => {
  it("BOOSTED + leftover false still hands off for MAX", () => {
    expect(
      driveDispatchRouting({
        plan: "MAX",
        fulfilment: "BOOSTED",
        leftoverFolderPremiumRail: false,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("BOOSTED + leftover null (never chose) still hands off", () => {
    expect(
      driveDispatchRouting({
        plan: "PRO",
        fulfilment: "BOOSTED",
        leftoverFolderPremiumRail: null,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("BOOSTED + leftover true is the same answer — leftover is not a second switch", () => {
    const a = driveDispatchRouting({
      plan: "MAX",
      fulfilment: "BOOSTED",
      leftoverFolderPremiumRail: true,
    });
    const b = driveDispatchRouting({
      plan: "MAX",
      fulfilment: "BOOSTED",
      leftoverFolderPremiumRail: false,
    });
    expect(a).toBe(b);
    expect(a).toBe("EXTERNAL_HANDOFF");
  });

  it("blindly passing leftover false into resolvePublishRouting WOULD downgrade — that is the bug a Drive caller must not do", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: false,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });
});

describe("leftover folder.premiumRail=true cannot upgrade a NORMAL campaign", () => {
  it("NORMAL + leftover true stays on the API rail", () => {
    expect(
      driveDispatchRouting({
        plan: "MAX",
        fulfilment: "NORMAL",
        leftoverFolderPremiumRail: true,
      }),
    ).toBe("AUTO_PUBLISH");
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        campaignBoosted: false,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("NORMAL + leftover false stays on the API rail", () => {
    expect(
      driveDispatchRouting({
        plan: "PRO",
        fulfilment: "NORMAL",
        leftoverFolderPremiumRail: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });
});

describe("Drive + plan / Sheet edges", () => {
  it("LITE on a boosted campaign still cannot take the partner rail", () => {
    expect(
      driveDispatchRouting({
        plan: "LITE",
        fulfilment: "BOOSTED",
        leftoverFolderPremiumRail: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("Sheet down: a leftover-false boosted folder still downgrades (availability is part of the rail)", () => {
    expect(
      driveDispatchRouting({
        plan: "MAX",
        fulfilment: "BOOSTED",
        leftoverFolderPremiumRail: false,
        premiumRailAvailable: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("the composer still treats a boosted campaign as the rail, leftover or not", () => {
    const offer = evaluatePremiumRailOffer(gate(), 1, true);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked).toBeNull();
  });
});
