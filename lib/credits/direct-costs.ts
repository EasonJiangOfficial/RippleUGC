import { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/pay-rate-constants";
import { BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH } from "@/lib/plan/boosted-campaigns";

/** Partner charge for one phone-posted platform destination. */
export const PREMIUM_POST_DIRECT_COST_CENTS_PER_DESTINATION = 20;

/** Client-safe shared view of the three current fulfillment direct costs. */
export const CREDIT_DIRECT_COSTS = Object.freeze({
  premiumPostDestinationCents: PREMIUM_POST_DIRECT_COST_CENTS_PER_DESTINATION,
  boostedAccountSetMonthCents: BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
  editCents: EDITOR_PAY_RATE_CENTS_V3,
});
