import { CREDIT_DIRECT_COSTS } from "@/lib/credits/direct-costs";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";
import { PRICING } from "@/lib/pricing-display";
import type {
  CreditCalculatorEconomicsPayload,
  PlanEconomics,
} from "@/lib/admin/credit-plan-economics-contract";

export type { PlanEconomics } from "@/lib/admin/credit-plan-economics-contract";

const PLAN_INPUTS = [
  { tier: "LITE", price: PRICING.lite.monthly, credits: null },
  { tier: "PRO", price: PRICING.pro.monthly, credits: MONTHLY_CREDIT_ALLOTMENT.PRO },
  { tier: "MAX", price: PRICING.max.monthly, credits: MONTHLY_CREDIT_ALLOTMENT.MAX },
] as const;

/**
 * Read-only plan economics for one to four selected destinations.
 * Direct-cost range assumes every included credit is redeemed, from all phone
 * posting (cheapest per credit) through all editing (dearest per credit).
 */
export function calculatePlanEconomics(destinationCount: number): PlanEconomics[] {
  if (!Number.isInteger(destinationCount) || destinationCount < 1 || destinationCount > 4) {
    throw new Error("Plan economics destination count must be a whole number from 1 to 4.");
  }

  const postingCreditsPerVideo = priceCredits("PREMIUM_POST", destinationCount);
  const editedCreditsPerVideo = postingCreditsPerVideo + priceCredits("EDIT");
  const postingCostPerCredit =
    (CREDIT_DIRECT_COSTS.premiumPostDestinationCents * destinationCount) /
    postingCreditsPerVideo;
  const editingCostPerCredit =
    CREDIT_DIRECT_COSTS.editCents / priceCredits("EDIT");

  return PLAN_INPUTS.map(({ tier, price, credits }) => {
    const meteredCredits = credits ?? 0;
    const fixedCostCents =
      INCLUDED_BOOSTED_CAMPAIGNS[tier] *
      CREDIT_DIRECT_COSTS.boostedAccountSetMonthCents;
    const directCostMinCents = fixedCostCents + meteredCredits * postingCostPerCredit;
    const directCostMaxCents = fixedCostCents + meteredCredits * editingCostPerCredit;
    const revenueCents = price * 100;
    const contributionMinCents = revenueCents - directCostMaxCents;
    const contributionMaxCents = revenueCents - directCostMinCents;

    return {
      tier,
      monthlyListPrice: price,
      includedBoostedDeals: INCLUDED_BOOSTED_CAMPAIGNS[tier],
      includedMonthlyCredits: credits,
      phonePostedVideos: meteredCredits === 0 ? 0 : Math.floor(meteredCredits / postingCreditsPerVideo),
      phonePostedEditedVideos: meteredCredits === 0 ? 0 : Math.floor(meteredCredits / editedCreditsPerVideo),
      directCostMinCents,
      directCostMaxCents,
      contributionMinCents,
      contributionMaxCents,
      contributionMarginMinPercent: (contributionMinCents / revenueCents) * 100,
      contributionMarginMaxPercent: (contributionMaxCents / revenueCents) * 100,
    };
  });
}

export function creditCalculatorEconomicsPayload(): CreditCalculatorEconomicsPayload {
  return {
    directCosts: {
      premiumPostDestinationCents: CREDIT_DIRECT_COSTS.premiumPostDestinationCents,
      boostedAccountSetMonthCents: CREDIT_DIRECT_COSTS.boostedAccountSetMonthCents,
      editCents: CREDIT_DIRECT_COSTS.editCents,
    },
    planEconomicsByDestination: {
      "1": calculatePlanEconomics(1),
      "2": calculatePlanEconomics(2),
      "3": calculatePlanEconomics(3),
      "4": calculatePlanEconomics(4),
    },
  };
}
