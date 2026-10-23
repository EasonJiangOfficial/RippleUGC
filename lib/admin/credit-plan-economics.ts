import { CREDIT_DIRECT_COSTS } from "@/lib/credits/direct-costs";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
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
 * Read-only plan economics. Since 2026-10-21 credits are spent on EDITING ONLY
 * (owner: "disable the credits system except for editing"; boosted posting
 * ended), so a plan's monthly credits (MONTHLY_CREDIT_ALLOTMENT: Pro 56, Max 80
 * after the retirement) convert straight into edits at priceCredits("EDIT")
 * each, and the direct cost of every redeemed credit is the editor's pay share.
 * Posting carries no credit and no per-destination cost, so `destinationCount`
 * no longer moves any figure; it stays in the signature because the payload is
 * keyed by it. The boosted fields of the contract stay and read 0.
 */
export function calculatePlanEconomics(destinationCount: number): PlanEconomics[] {
  if (!Number.isInteger(destinationCount) || destinationCount < 1 || destinationCount > 4) {
    throw new Error("Plan economics destination count must be a whole number from 1 to 4.");
  }

  const editCredits = priceCredits("EDIT");
  const editingCostPerCredit = CREDIT_DIRECT_COSTS.editCents / editCredits;

  return PLAN_INPUTS.map(({ tier, price, credits }) => {
    const meteredCredits = credits ?? 0;
    const directCostCents = meteredCredits * editingCostPerCredit;
    const revenueCents = price * 100;
    const contributionCents = revenueCents - directCostCents;
    const marginPercent = (contributionCents / revenueCents) * 100;

    return {
      tier,
      monthlyListPrice: price,
      includedBoostedDeals: 0,
      includedMonthlyCredits: credits,
      phonePostedVideos: 0,
      phonePostedEditedVideos: Math.floor(meteredCredits / editCredits),
      directCostMinCents: directCostCents,
      directCostMaxCents: directCostCents,
      contributionMinCents: contributionCents,
      contributionMaxCents: contributionCents,
      contributionMarginMinPercent: marginPercent,
      contributionMarginMaxPercent: marginPercent,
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
