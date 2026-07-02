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

/**
 * Stripe price IDs come from env ONLY (no hardcoded IDs). Required in every
 * runtime that runs checkout / the webhook / Stripe reconcile:
 *   STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY            (Pro)
 *   STRIPE_PRICE_MAX_MONTHLY, STRIPE_PRICE_MAX_YEARLY    (Max)
 * Empty-string fallback keeps types as string and avoids an import-time
 * crash; checkout/webhook surface a clear error if a price id is missing.
 */
export const PLANS = {
  PRO: {
    name: "Pro",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_PRICE_MONTHLY ?? "",
    yearlyPriceId: process.env.STRIPE_PRICE_YEARLY ?? "",
  },
  MAX: {
    name: "Max",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_PRICE_MAX_MONTHLY ?? "",
    yearlyPriceId: process.env.STRIPE_PRICE_MAX_YEARLY ?? "",
  },
} as const;

export type Plan = "FREE" | "PRO" | "MAX" | "ADMIN";

/**
 * LEGACY price ids — when prices rotate (e.g. the 2026-07 raise), existing
 * subscribers keep renewing on the OLD Stripe prices. Move the retired ids
 * into these comma-separated env vars so webhooks/plan-sync keep mapping
 * those renewals to the right tier instead of alerting "unmapped price id".
 */
function parseLegacyIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
const LEGACY_PRO_IDS = parseLegacyIds(process.env.STRIPE_PRICE_LEGACY_PRO);
const LEGACY_MAX_IDS = parseLegacyIds(process.env.STRIPE_PRICE_LEGACY_MAX);

export function planForPriceId(priceId: string): "PRO" | "MAX" | null {
  // Empty env → empty id; never match a real Stripe price against "".
  if (!priceId) return null;
  if (
    priceId === PLANS.PRO.monthlyPriceId ||
    priceId === PLANS.PRO.yearlyPriceId ||
    LEGACY_PRO_IDS.includes(priceId)
  ) {
    return "PRO";
  }
  if (
    priceId === PLANS.MAX.monthlyPriceId ||
    priceId === PLANS.MAX.yearlyPriceId ||
    LEGACY_MAX_IDS.includes(priceId)
  ) {
    return "MAX";
  }
  return null;
}
