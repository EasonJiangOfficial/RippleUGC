/**
 * Referral checkout compatibility seam. The program is cash-only: referral
 * attribution never changes what the referred creator pays.
 */
import type Stripe from "stripe";

export type CheckoutDiscount =
  Stripe.Checkout.SessionCreateParams.Discount;

/**
 * Retained for source compatibility with checkout callers and old tests.
 * Existing stored coupon/promotion IDs are history only and are never spent.
 */
export async function getReferralCheckoutDiscounts(
  _userId: string,
): Promise<CheckoutDiscount[] | undefined> {
  return undefined;
}

/**
 * Cash-only referrals leave the checkout byte-for-byte untouched. This also
 * preserves unrelated loyalty coupons and general promotion-code settings.
 */
export async function applyReferralDiscountToCheckoutSessionParams(
  _userId: string,
  baseParams: Stripe.Checkout.SessionCreateParams,
): Promise<Stripe.Checkout.SessionCreateParams> {
  return baseParams;
}
