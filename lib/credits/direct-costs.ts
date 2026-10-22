import { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/pay-rate-constants";
import { BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH } from "@/lib/plan/boosted-campaigns";

/** Partner charge for one phone-posted platform destination. */
export const PREMIUM_POST_DIRECT_COST_CENTS_PER_DESTINATION = 20;

/**
 * Client-safe shared view of the fulfillment direct costs.
 *
 * Since 2026-10-21 credits pay for editing only, so `editCents` is the one
 * cost a credit can incur. The two boosted-era costs are kept (unchanged facts
 * about what the partner charged) only because admin economics still reads
 * the shape; no credit charge reaches them.
 */
export const CREDIT_DIRECT_COSTS = Object.freeze({
  premiumPostDestinationCents: PREMIUM_POST_DIRECT_COST_CENTS_PER_DESTINATION,
  boostedAccountSetMonthCents: BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
  editCents: EDITOR_PAY_RATE_CENTS_V3,
});
