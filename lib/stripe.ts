import Stripe from "stripe";
import { TRIAL_DAYS } from "@/lib/trial-gate";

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

/**
 * Trial duration in milliseconds. Derived from `TRIAL_DAYS` so the number the
 * gate enforces and the number registration stamps into `trialEndsAt` are one
 * number, not two that agree by luck.
 *
 * ⚠️ APP-SIDE ONLY. Nothing here reaches Stripe — we never pass
 * `trial_period_days` on a subscription. This constant's only job is to write
 * `User.trialEndsAt` at registration (`app/api/auth/register/route.ts`), on a
 * creator-trial grant (`lib/plan/creator-trial-grant.ts`) and on trial restore
 * (`lib/connected-account/trial-restore.ts`), which is precisely the column
 * `needsTrialDecision` compares to `now`. So there is no Stripe-side trial
 * window that could disagree with the app-side clock.
 */
export const TRIAL_DURATION_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;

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

/**
 * VA-warmup ADD-ON price ids (VA product, #172). The add-on is a SEPARATE
 * Stripe subscription bought by an org, distinct from the plan subscription.
 * Env-driven ONLY (no hardcoded ids):
 *   STRIPE_WARMUP_PRICE_ID          (monthly — required to sell the add-on)
 *   STRIPE_WARMUP_YEARLY_PRICE_ID   (yearly — optional)
 *   STRIPE_WARMUP_PRICE_LEGACY      (comma-separated retired ids — optional)
 * Empty-string fallbacks keep types string and never crash at import; a missing
 * id surfaces a clear error in the warmup-checkout route.
 */
export const WARMUP_ADDON = {
  monthlyPriceId: process.env.STRIPE_WARMUP_PRICE_ID ?? "",
  yearlyPriceId: process.env.STRIPE_WARMUP_YEARLY_PRICE_ID ?? "",
} as const;

const LEGACY_WARMUP_IDS = parseLegacyIds(process.env.STRIPE_WARMUP_PRICE_LEGACY);

/**
 * Is this Stripe price id the VA-warmup add-on's price? Used by the webhook to
 * route warmup-subscription events to the entitlement handlers (NEVER to
 * activatePro/deactivatePro, which map plan tiers). An empty env id can never
 * match a real Stripe price ("" is never a live price id).
 */
export function isWarmupPriceId(priceId: string | null | undefined): boolean {
  if (!priceId) return false;
  return (
    priceId === WARMUP_ADDON.monthlyPriceId ||
    priceId === WARMUP_ADDON.yearlyPriceId ||
    LEGACY_WARMUP_IDS.includes(priceId)
  );
}

/**
 * Explicit allowlist: is this Stripe price id a self-serve PRO or MAX PLAN
 * price — current OR retired (see LEGACY_PRO_IDS / LEGACY_MAX_IDS)? This is the
 * `planForPriceId`, so it returns:
 *   - true  for any live/legacy PRO or MAX price id;
 *   - false for the VA-warmup ADD-ON price ids, any unmapped id, and an
 *            empty/unset env id.
 */
export function isLegacyPlanPriceId(
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  const plan = planForPriceId(priceId);
  return plan === "PRO" || plan === "MAX";
}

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
