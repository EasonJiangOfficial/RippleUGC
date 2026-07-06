/**
 * Auto-apply referral checkout discounts for referred creators at signup.
 */
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import {
  getReferralProgramSettings,
  isReferralProgramActive,
} from "@/lib/referral/settings";

export type CheckoutDiscount =
  Stripe.Checkout.SessionCreateParams.Discount;

/**
 * Returns Stripe checkout discounts when the user has a valid SIGNED_UP
 * non-self-referral attribution and the program is active.
 */
export async function getReferralCheckoutDiscounts(
  userId: string,
): Promise<CheckoutDiscount[] | undefined> {
  if (!(await isReferralProgramActive())) {
    return undefined;
  }

  const attribution = await prisma.referralAttribution.findUnique({
    where: { referredUserId: userId },
    select: { status: true, isSelfReferral: true },
  });

  if (
    !attribution ||
    attribution.status !== "SIGNED_UP" ||
    attribution.isSelfReferral
  ) {
    return undefined;
  }

  const settings = await getReferralProgramSettings();
  if (settings.stripePromotionCodeId) {
    return [{ promotion_code: settings.stripePromotionCodeId }];
  }
  if (settings.stripeCouponId) {
    return [{ coupon: settings.stripeCouponId }];
  }

  return undefined;
}

/**
 * Merges referral discounts into checkout session params. When discounts are
 * applied, `allow_promotion_codes` is omitted (Stripe disallows both).
 */
export async function applyReferralDiscountToCheckoutSessionParams(
  userId: string,
  baseParams: Stripe.Checkout.SessionCreateParams,
): Promise<Stripe.Checkout.SessionCreateParams> {
  const discounts = await getReferralCheckoutDiscounts(userId);
  if (!discounts?.length) {
    return baseParams;
  }

  const { allow_promotion_codes: _omit, ...rest } = baseParams;
  return {
    ...rest,
    discounts,
  };
}
