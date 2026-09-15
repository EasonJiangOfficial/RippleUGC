import { describe, expect, it } from "vitest";
import {
  calculatePlanEconomics,
  type PlanEconomics,
} from "../../admin/credit-plan-economics";
import { PRICING } from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT } from "../plans";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";

const tier = (rows: readonly PlanEconomics[], name: PlanEconomics["tier"]) =>
  rows.find((row) => row.tier === name)!;

describe("included-plan economics", () => {
  it("derives prices, account sets, and credits from canonical plan records", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "LITE")).toMatchObject({
      monthlyListPrice: PRICING.lite.monthly,
      includedBoostedDeals: INCLUDED_BOOSTED_CAMPAIGNS.LITE,
      includedMonthlyCredits: null,
    });
    expect(tier(rows, "PRO")).toMatchObject({
      monthlyListPrice: PRICING.pro.monthly,
      includedBoostedDeals: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
      includedMonthlyCredits: MONTHLY_CREDIT_ALLOTMENT.PRO,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      monthlyListPrice: PRICING.max.monthly,
      includedBoostedDeals: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
      includedMonthlyCredits: MONTHLY_CREDIT_ALLOTMENT.MAX,
    });
  });

  it("shows four-destination capacity with and without editing", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "LITE")).toMatchObject({
      phonePostedVideos: 0,
      phonePostedEditedVideos: 0,
    });
    expect(tier(rows, "PRO")).toMatchObject({
      phonePostedVideos: 45,
      phonePostedEditedVideos: 15,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      phonePostedVideos: 95,
      phonePostedEditedVideos: 31,
    });
  });

  it("changes video capacity with the selected destination count", () => {
    expect(tier(calculatePlanEconomics(1), "PRO")).toMatchObject({
      phonePostedVideos: 180,
      phonePostedEditedVideos: 20,
    });
    expect(tier(calculatePlanEconomics(3), "MAX")).toMatchObject({
      phonePostedVideos: 126,
      phonePostedEditedVideos: 34,
    });
  });

  it("models the full-credit direct-cost and contribution range", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "PRO")).toMatchObject({
      directCostMinCents: 6100,
      directCostMaxCents: 10375,
      contributionMinCents: 4525,
      contributionMaxCents: 8800,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      directCostMinCents: 15100,
      directCostMaxCents: 24125,
      contributionMinCents: 10775,
      contributionMaxCents: 19800,
    });
  });

  it.each([0, 5, 1.5, Number.NaN])("rejects an invalid destination count: %s", (count) => {
    expect(() => calculatePlanEconomics(count)).toThrow(/destination count/i);
  });
});
