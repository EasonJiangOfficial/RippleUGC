import Stripe from "stripe";

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: "2026-02-25.clover",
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
