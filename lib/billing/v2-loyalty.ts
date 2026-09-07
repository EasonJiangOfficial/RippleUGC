/**
 * Creator Catalyst's 10% first-month offer (owner, 2026-09-06).
 * Display and both purchase paths use the same server-loaded membership.
 * The old 30% coupon environment variable is deliberately not read: changing
 * copy without changing the actual Stripe coupon would promise the wrong price.
 *
 * Monthly only, once per person. Checkout claims on successful activation;
 * a live subscription claims after Stripe accepts the in-place plan change.
 * Referrals keep precedence; an unused Catalyst offer remains unclaimed.
 */
import type Stripe from "stripe";

export const V2_LOYALTY_PERCENT_OFF = 10;
export const V2_MERGE_AT: Date | null = null;
export const CATALYST_LOYALTY_BRAND_ID = "cmq2rfc8i0002la04nfghbk8v";
export const V2_LOYALTY_MEMBERSHIP_INCLUDE = {
  creatorMemberships: {
    where: { brandId: CATALYST_LOYALTY_BRAND_ID },
    select: { brandId: true },
    take: 1,
  },
} as const;
export function v2LoyaltyCouponId(): string | null {
  return process.env.STRIPE_CATALYST_LOYALTY_COUPON_ID?.trim() || null;
}
export interface V2LoyaltyUser {
  migratedFromV1At: Date | null;
  createdAt: Date;
  v2LoyaltyClaimedAt: Date | null;
  /** Populated by Prisma, never from the request body. Missing fails closed. */
  creatorMemberships?: readonly { brandId: string }[];
  creatorTrialOfferAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
}
/** Historical cohort utility. This is no longer discount eligibility. */
export function isPreV2User(user: V2LoyaltyUser): boolean {
  return (
    !!user.migratedFromV1At ||
    (V2_MERGE_AT !== null && user.createdAt < V2_MERGE_AT)
  );
}
export interface V2LoyaltyOffer {
  couponId: string;
  percentOff: number;
}
export function v2LoyaltyOffer(
  user: V2LoyaltyUser,
  interval: "monthly" | "yearly",
): V2LoyaltyOffer | null {
  if (interval !== "monthly" || user.v2LoyaltyClaimedAt) return null;
  if (
    !user.creatorMemberships?.some(
      (m) => m.brandId === CATALYST_LOYALTY_BRAND_ID,
    )
  )
    return null;
  const couponId = v2LoyaltyCouponId();
  return couponId ? { couponId, percentOff: V2_LOYALTY_PERCENT_OFF } : null;
}
export const V2_LOYALTY_METADATA_KEY = "v2Loyalty";
export const V2_LOYALTY_METADATA_VALUE = "1";
export const CREATOR_TRIAL_CHOICE_METADATA_KEY = "creatorTrialChoice";
export function subscriptionCarriedV2Loyalty(
  metadata: { [k: string]: string } | null | undefined,
): boolean {
  return metadata?.[V2_LOYALTY_METADATA_KEY] === V2_LOYALTY_METADATA_VALUE;
}
export function isCreatorTrialPlanChoice(user: V2LoyaltyUser, now = new Date()): boolean {
  return !user.creatorTrialCompletedAt && !!user.creatorTrialOfferAt && user.creatorTrialOfferAt <= now;
}
export function applyV2LoyaltyDiscountToCheckoutSessionParams(
  user: V2LoyaltyUser,
  interval: "monthly" | "yearly",
  baseParams: Stripe.Checkout.SessionCreateParams,
): Stripe.Checkout.SessionCreateParams {
  // An explicit paid plan choice completes the rollout only after its Stripe
  // activation. Abandoned checkout never consumes the offer or trial.
  const params =
    isCreatorTrialPlanChoice(user)
      ? {
          ...baseParams,
          subscription_data: {
            ...baseParams.subscription_data,
            metadata: {
              ...baseParams.subscription_data?.metadata,
              [CREATOR_TRIAL_CHOICE_METADATA_KEY]: "1",
            },
          },
        }
      : baseParams;
  if (params.discounts?.length) return params;
  const offer = v2LoyaltyOffer(user, interval);
  if (!offer) return params;
  const { allow_promotion_codes: _omit, ...rest } = params;
  return {
    ...rest,
    discounts: [{ coupon: offer.couponId }],
    subscription_data: {
      ...params.subscription_data,
      metadata: {
        ...params.subscription_data?.metadata,
        [V2_LOYALTY_METADATA_KEY]: V2_LOYALTY_METADATA_VALUE,
      },
    },
  };
}
export function v2LoyaltySubscriptionDiscounts(
  user: V2LoyaltyUser,
  interval: "monthly" | "yearly",
): Stripe.SubscriptionUpdateParams.Discount[] | undefined {
  const offer = v2LoyaltyOffer(user, interval);
  // undefined preserves an unrelated grant; [] would clear all discounts.
  return offer ? [{ coupon: offer.couponId }] : undefined;
}
