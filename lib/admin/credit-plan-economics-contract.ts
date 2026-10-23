export type PlanEconomicsTier = "LITE" | "PRO" | "MAX";

export interface PlanEconomics {
  tier: PlanEconomicsTier;
  monthlyListPrice: number;
  includedBoostedDeals: number;
  includedMonthlyCredits: number | null;
  phonePostedVideos: number;
  phonePostedEditedVideos: number;
  directCostMinCents: number;
  directCostMaxCents: number;
  contributionMinCents: number;
  contributionMaxCents: number;
  contributionMarginMinPercent: number;
  contributionMarginMaxPercent: number;
}

export interface CreditCalculatorEconomicsPayload {
  directCosts: {
    premiumPostDestinationCents: number;
    boostedAccountSetMonthCents: number;
    editCents: number;
  };
  planEconomicsByDestination: Record<"1" | "2" | "3" | "4", PlanEconomics[]>;
}
