/**
 * Creator vs editor — money and bind polarity must not leak across roles.
 *
 * A creator pays for a boost and a premium post. An editor is paid on job
 * request. Connect mode is a CAMPAIGN fact, not a role fact: an editor seat
 * does not make a normal campaign admin-controlled, and a creator seat does
 * not let them bind a boosted handle.
 */
import { describe, expect, it } from "vitest";

import {
  CAMPAIGN_CONNECT_MODE,
  campaignConnectMode,
  isAdminControlledConnect,
  NOT_ADMIN_CONTROLLED_MESSAGE,
  ADMIN_CONTROLLED_CONNECT_MESSAGE,
} from "@/lib/connected-account/admin-connect-policy";
import { EDITOR_WITHDRAWAL_MINIMUM_CREDITS } from "@/lib/editor/withdrawal";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  quoteCampaignBoost,
} from "@/lib/plan/boosted-campaigns";
import {
  approveSpendsCreditsCopy,
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 80,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

describe("connect mode is a campaign fact, not a role fact", () => {
  it("a creator's NORMAL campaign stays creator-connected", () => {
    expect(campaignConnectMode({ fulfilment: "NORMAL" })).toBe(
      CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
    );
    expect(isAdminControlledConnect({ fulfilment: "NORMAL" })).toBe(false);
  });

  it("a creator's BOOSTED campaign is admin-controlled even though the creator owns it", () => {
    expect(isAdminControlledConnect({ fulfilment: "BOOSTED" })).toBe(true);
    expect(ADMIN_CONTROLLED_CONNECT_MESSAGE).toMatch(/Ripple team/i);
  });

  it("an admin cannot take over a NORMAL campaign — the refusal names the rule", () => {
    expect(NOT_ADMIN_CONTROLLED_MESSAGE).toMatch(/not boosted/i);
    expect(campaignConnectMode({ fulfilment: "NORMAL" })).toBe(
      CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
    );
  });
});

describe("creator money vs editor money", () => {
  it("a creator's extra boost and an editor's withdrawal floor are different actions", () => {
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBeGreaterThan(0);
    expect(EDITOR_WITHDRAWAL_MINIMUM_CREDITS).toBeGreaterThan(0);
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).not.toBe(EDITOR_WITHDRAWAL_MINIMUM_CREDITS);
  });

  it("only handoff plans may buy a boost — an editor-shaped ADMIN plan cannot", () => {
    expect(isExternalHandoffPlan("ADMIN")).toBe(false);
    expect(quoteCampaignBoost("ADMIN", 0).eligible).toBe(false);
    expect(quoteCampaignBoost("PRO", 0).eligible).toBe(true);
  });

  it("approve-spend copy talks to the creator, never to the editor", () => {
    expect(approveSpendsCreditsCopy({ audience: "creator", credits: 1.5 })).toMatch(
      /your boosted credits|Approving spends/i,
    );
    expect(approveSpendsCreditsCopy({ audience: "anonymous" })).toMatch(/this creator/i);
    expect(approveSpendsCreditsCopy({ audience: "anonymous" })).not.toMatch(/editor/i);
  });

  it("a creator short of credits is blocked on a boosted campaign; an unmetered plan is not shown a price", () => {
    const short = evaluatePremiumRailOffer(gate({ balanceCredits: 0 }), 2, true);
    expect(short.offered).toBe(true);
    if (!short.offered) throw new Error("narrow");
    expect(short.blocked?.reason).toBe("INSUFFICIENT_CREDITS");

    const unmetered = evaluatePremiumRailOffer(gate({ creditMetered: false }), 2, true);
    expect(unmetered.offered).toBe(true);
    if (!unmetered.offered) throw new Error("narrow");
    expect(unmetered.creditMetered).toBe(false);
    expect(unmetered.shortfallCredits).toBe(0);
  });
});
