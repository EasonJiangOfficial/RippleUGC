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

// Re-derived 2026-10-21 for the editing-only allotments (PRO 56, MAX 80).
// The module under test (lib/admin/credit-plan-economics.ts) still models the
// boosted-era cost range; its owner rewrites it editing-only.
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
      phonePostedVideos: 28,
      phonePostedEditedVideos: 9,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      phonePostedVideos: 40,
      phonePostedEditedVideos: 13,
    });
  });

  it("changes video capacity with the selected destination count", () => {
    expect(tier(calculatePlanEconomics(1), "PRO")).toMatchObject({
      phonePostedVideos: 112,
      phonePostedEditedVideos: 12,
    });
    expect(tier(calculatePlanEconomics(3), "MAX")).toMatchObject({
      phonePostedVideos: 53,
      phonePostedEditedVideos: 14,
    });
  });

  it("models the full-credit direct-cost and contribution range", () => {
    const rows = calculatePlanEconomics(4);
    expect(tier(rows, "PRO")).toMatchObject({
      directCostMinCents: 4740,
      directCostMaxCents: 7400,
      contributionMinCents: 7500,
      contributionMaxCents: 10160,
    });
    expect(tier(rows, "MAX")).toMatchObject({
      directCostMinCents: 10700,
      directCostMaxCents: 14500,
      contributionMinCents: 20400,
      contributionMaxCents: 24200,
    });
  });

  it.each([0, 5, 1.5, Number.NaN])("rejects an invalid destination count: %s", (count) => {
    expect(() => calculatePlanEconomics(count)).toThrow(/destination count/i);
  });
});
