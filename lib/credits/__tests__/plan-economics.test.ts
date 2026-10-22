import { describe, expect, it } from "vitest";
import {
  calculatePlanEconomics,
  type PlanEconomics,
} from "../../admin/credit-plan-economics";
import { PRICING } from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "../plans";

const tier = (rows: readonly PlanEconomics[], name: PlanEconomics["tier"]) =>
  rows.find((row) => row.tier === name)!;

// Re-derived 2026-10-21 for editing-only credits (owner: "Editing only, no
// refund"; "Pro 56 / Max 80"). Every credit is redeemed as editing at
// $3.50 editor pay per 4-credit edit = $0.875 a credit, so:
//   PRO  $69 − 56 × $0.875 = $20.00  (29%)   14 edits
//   MAX  $99 − 80 × $0.875 = $29.00  (29.3%) 20 edits
// Posting costs nothing and has no destination cost, so no boosted or
// phone-posting capacity is modelled on any tier.
describe("included-plan economics", () => {
  it("derives prices and credits from canonical plan records, with no boosted deals", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "LITE")).toMatchObject({
      monthlyListPrice: PRICING.lite.monthly,
      includedBoostedDeals: 0,
      includedMonthlyCredits: null,
    });
    expect(tier(rows, "PRO")).toMatchObject({
      monthlyListPrice: PRICING.pro.monthly,
      includedBoostedDeals: 0,
      includedMonthlyCredits: MONTHLY_CREDIT_ALLOTMENT.PRO,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      monthlyListPrice: PRICING.max.monthly,
      includedBoostedDeals: 0,
      includedMonthlyCredits: MONTHLY_CREDIT_ALLOTMENT.MAX,
    });
  });

  it("turns a month of credits into whole edits and no phone-posted videos", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "LITE")).toMatchObject({ phonePostedVideos: 0, phonePostedEditedVideos: 0 });
    expect(tier(rows, "PRO")).toMatchObject({ phonePostedVideos: 0, phonePostedEditedVideos: 14 });
    expect(tier(rows, "MAX")).toMatchObject({ phonePostedVideos: 0, phonePostedEditedVideos: 20 });
  });

  it("does not move any figure with the destination count — posting is free", () => {
    for (const count of [1, 2, 3]) {
      expect(calculatePlanEconomics(count)).toEqual(calculatePlanEconomics(4));
    }
  });

  it("models the full-credit editing cost and the owner's ~29% margin", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "PRO")).toMatchObject({
      directCostMinCents: 4900,
      directCostMaxCents: 4900,
      contributionMinCents: 2000,
      contributionMaxCents: 2000,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      directCostMinCents: 7000,
      directCostMaxCents: 7000,
      contributionMinCents: 2900,
      contributionMaxCents: 2900,
    });
    expect(Math.round(tier(rows, "PRO").contributionMarginMinPercent)).toBe(29);
    expect(Math.round(tier(rows, "MAX").contributionMarginMinPercent)).toBe(29);
  });

  it.each([0, 5, 1.5, Number.NaN])("rejects an invalid destination count: %s", (count) => {
    expect(() => calculatePlanEconomics(count)).toThrow(/destination count/i);
  });
});
