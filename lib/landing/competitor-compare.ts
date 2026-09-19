/**
 * Honest Buffer / Repurpose / Ripple numbers for the landing compare.
 *
 * Owner, 2026-09-18: put a check table on the landing page against Buffer
 * and Repurpose. Ripple costs more. They schedule. Ripple edits, warms up,
 * and posts on phones.
 *
 * Prices checked 2026-09-19:
 *   Buffer Essentials is $6 / channel / month on monthly billing
 *     (buffer.com/pricing). Four channels = $24.
 *   Repurpose Starter is $35 / month (repurpose.io/pricing).
 *   Ripple Pro is {@link MONTHLY_LIST_PRICE}.pro.
 */
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import { WARMUP_PLATFORMS_PER_ACCOUNT_SET } from "@/lib/landing/earnings-flow";

export const BUFFER_ESSENTIALS_PER_CHANNEL_USD = 6;
export const REPURPOSE_STARTER_USD = 35;

export const competitorCompare = {
  platforms: WARMUP_PLATFORMS_PER_ACCOUNT_SET,
  bufferPerChannelUsd: BUFFER_ESSENTIALS_PER_CHANNEL_USD,
  bufferMonthUsd:
    BUFFER_ESSENTIALS_PER_CHANNEL_USD * WARMUP_PLATFORMS_PER_ACCOUNT_SET,
  repurposeMonthUsd: REPURPOSE_STARTER_USD,
  rippleMonthUsd: MONTHLY_LIST_PRICE.pro,
} as const;
