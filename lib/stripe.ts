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
 *   STRIPE_ULTRA_PRICE_ID, STRIPE_ULTRA_YEARLY_PRICE_ID  (Ultra — operator-
 *   granted, never sold via self-serve checkout; optional in most runtimes)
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
  ULTRA: {
    name: "Ultra",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_ULTRA_PRICE_ID ?? "",
    yearlyPriceId: process.env.STRIPE_ULTRA_YEARLY_PRICE_ID ?? "",
  },
} as const;

/**
 * ⚠️ THIS UNION HAD SILENTLY DRIFTED. Until the V2 tier restructure it read
 * `"FREE" | "PRO" | "MAX" | "ULTRA" | "ADMIN"` — missing `LITE`, which had
 * already been added to schema.prisma and to the three OTHER hand-written
 * copies of this union. `tsc --noEmit` stayed green for one reason only: this
 * export has ZERO importers, so nothing ever tried to assign Prisma's `Plan` to
 * it. "Nobody uses it" is not a drift guard, and it is exactly why the union is
 * now defined once, in lib/plan-tiers.ts, with a compile-time equivalence
 * assertion against Prisma in both directions.
 *
 * Kept (rather than deleted) because it is a published export of a widely
 * imported module and removing it is a breaking change this unit does not need
 * to make. Do NOT re-inline the literals here.
 *
 * NOTE: this is the union of PLAN TIERS, which is a different thing from the
 * tiers Stripe can SELL. `planForPriceId` below returns only PRO | MAX | ULTRA
 * | null — there is deliberately no LITE price id yet.
 */
export type Plan = import("@/lib/plan-tiers").PlanTier;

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
 * "legacy tier" an Ultra approvee is leaving behind. It resolves through
 * `planForPriceId`, so it returns:
 *   - true  for any live/legacy PRO or MAX price id;
 *   - false for the ULTRA price ids, the VA-warmup ADD-ON price ids, any
 *            unmapped id, and an empty/unset env id.
 *
 * Used by the Ultra-approve legacy-sub cancel to build an EXPLICIT price
 * allowlist instead of defining "legacy" as "anything that isn't warmup" — so
 * it can never cancel the new Ultra subscription, the warmup add-on, or an
 * unrelated subscription that happens to sit on the customer.
 */
export function isLegacyPlanPriceId(
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  const plan = planForPriceId(priceId);
  return plan === "PRO" || plan === "MAX";
}

export function planForPriceId(priceId: string): "PRO" | "MAX" | "ULTRA" | null {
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
  // Ultra is operator-granted; the env ids are usually unset. The `!priceId`
  // guard above plus these equality checks mean an EMPTY env id can never
  // match (a real Stripe price is never ""), so unset envs never map.
  if (
    priceId === PLANS.ULTRA.monthlyPriceId ||
    priceId === PLANS.ULTRA.yearlyPriceId
  ) {
    return "ULTRA";
  }
  return null;
}
