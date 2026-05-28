import Stripe from "stripe";

let _stripe: Stripe | null = null;

export function getStripe(): Stripe {
  if (!_stripe) {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error("STRIPE_SECRET_KEY is not set");
    }
    _stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: "2026-02-25.clover",
    });
  }
  return _stripe;
}

/** @deprecated Use getStripe() instead — kept for backwards compat */
export const stripe = new Proxy({} as Stripe, {
  get(_target, prop) {
    return (getStripe() as unknown as Record<string | symbol, unknown>)[prop];
  },
});

/** Trial duration in milliseconds (7 days). */
export const TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

export const PLANS = {
  PRO: {
    name: "Pro",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId:
      process.env.STRIPE_PRICE_MONTHLY ?? "price_1TbxdfFDeEerKtlLamF2v0dA",
    yearlyPriceId:
      process.env.STRIPE_PRICE_YEARLY ?? "price_1TbxdfFDeEerKtlLwFofFweL",
  },
  MAX: {
    name: "Max",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId:
      process.env.STRIPE_PRICE_MAX_MONTHLY ?? "price_1Tbxf1FDeEerKtlLQs4LA7Sg",
    yearlyPriceId:
      process.env.STRIPE_PRICE_MAX_YEARLY ?? "price_1TbxfTFDeEerKtlLef8Em4Lj",
  },
} as const;

export type Plan = "FREE" | "PRO" | "MAX" | "ADMIN";

export function planForPriceId(priceId: string): "PRO" | "MAX" | null {
  if (
    priceId === PLANS.PRO.monthlyPriceId ||
    priceId === PLANS.PRO.yearlyPriceId
  ) {
    return "PRO";
  }
  if (
    priceId === PLANS.MAX.monthlyPriceId ||
    priceId === PLANS.MAX.yearlyPriceId
  ) {
    return "MAX";
  }
  return null;
}
