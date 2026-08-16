/**
 * Refunds / cancel / delete — money-backwards interactions.
 *
 * Un-boost refunds nothing (owner cost is already spent). A premium-post
 * refund is a different reference and must not be confused with a boost
 * refund. Delete of a live/posted row is hidden; a planned row may delete.
 */
import { describe, expect, it } from "vitest";

import { deleteActionFor } from "@/lib/planner/delete-decision";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_REF_TYPE,
  BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST,
  boostedCampaignChargeKey,
  quoteCampaignBoost,
} from "@/lib/plan/boosted-campaigns";
import { PREMIUM_RAIL_CREDIT_COST, premiumApproveCredits } from "@/lib/plan/premium-rail";

describe("un-boost does not give the period back", () => {
  it("the policy flag is false", () => {
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });

  it("turning a paid extra OFF still named a recurring 50-credit price — that money stays spent", () => {
    const quote = quoteCampaignBoost("PRO", 1);
    expect(quote.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(quote.recurringCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });

  it("the boost charge key is per (campaign, cycle) — a cancel in-cycle cannot mint a second key", () => {
    const a = boostedCampaignChargeKey("camp-1", "2026-07-15");
    const b = boostedCampaignChargeKey("camp-1", "2026-07-15");
    const next = boostedCampaignChargeKey("camp-1", "2026-08-15");
    const other = boostedCampaignChargeKey("camp-2", "2026-07-15");
    expect(a).toBe(b);
    expect(a).toBe("boosted-campaign:camp-1:2026-07-15");
    expect(next).not.toBe(a);
    expect(other).not.toBe(a);
    expect(BOOSTED_CAMPAIGN_REF_TYPE).toBe("BOOSTED_CAMPAIGN");
  });
});

describe("premium-post money is a different reference from a boost", () => {
  it("approve-spend on 3 platforms is not the 50-credit boost price", () => {
    expect(premiumApproveCredits(3)).toBe(PREMIUM_RAIL_CREDIT_COST * 3);
    expect(premiumApproveCredits(3)).not.toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
  });

  it("a 1-platform premium post is a half-credit; a boost extra is a whole 50", () => {
    expect(PREMIUM_RAIL_CREDIT_COST).toBe(0.5);
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBe(50);
  });
});

describe("delete / cancel of a planner row is not a boost refund", () => {
  it("a scheduled planned row may delete; a posted row is hidden", () => {
    expect(
      deleteActionFor({ postId: "p1", status: "SCHEDULED", creativePhase: "PLANNED" }),
    ).toBe("delete");
    expect(
      deleteActionFor({ postId: "p1", status: "PUBLISHED", creativePhase: "POSTED" }),
    ).toBe("hidden");
  });

  it("a live partial publish cannot be hard-deleted from the planner", () => {
    expect(
      deleteActionFor({
        postId: "p2",
        status: "PARTIALLY_PUBLISHED",
        creativePhase: "POSTING",
      }),
    ).toBe("hidden");
  });

  it("deleting a planned row does not imply a boost refund", () => {
    expect(deleteActionFor({ postId: "p3", status: "SCHEDULED", creativePhase: "SCRIPT" })).toBe(
      "delete",
    );
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });
});
