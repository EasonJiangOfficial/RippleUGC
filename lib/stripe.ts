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
    monthlyPriceId: process.env.STRIPE_PRICE_MONTHLY!, // $30/mo
    yearlyPriceId: process.env.STRIPE_PRICE_YEARLY!,   // $240/yr ($20/mo)
  },
} as const;

export type Plan = "FREE" | "PRO";
