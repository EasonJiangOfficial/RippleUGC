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
 *   STRIPE_LITE_PRICE_MONTHLY, STRIPE_LITE_PRICE_YEARLY  (Lite — added 2026-07-31)
 *   STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY            (Pro)
 *   STRIPE_PRICE_MAX_MONTHLY, STRIPE_PRICE_MAX_YEARLY    (Max)
 * Empty-string fallback keeps types as string and avoids an import-time
 * crash; checkout/webhook surface a clear error if a price id is missing.
 *
 * ⚠️ The Pro env vars are UNPREFIXED (`STRIPE_PRICE_MONTHLY`) for historical
 * reasons — Pro was the only paid tier when they were introduced. Lite follows
 * Max's prefixed convention. Do NOT rename the Pro vars to match: they are set
 * in Vercel, Railway and Stripe webhooks today, and a rename silently empties
 * them, which `planForPriceId` would then read as "unmapped price id" for every
 * existing Pro subscriber.
 */
export const PLANS = {
  LITE: {
    name: "Lite",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_LITE_PRICE_MONTHLY ?? "",
    yearlyPriceId: process.env.STRIPE_LITE_PRICE_YEARLY ?? "",
  },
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

/**
 * ⚠️ THIS UNION HAD SILENTLY DRIFTED. Until the V2 tier restructure it was a
 * hand-written copy missing `LITE`, which had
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
 * tiers Stripe can SELL. `planForPriceId` returns {@link SellablePlan} | null —
 * LITE, PRO and MAX. FREE and ADMIN are in the union but are never sellable.
 */
export type Plan = import("@/lib/plan-tiers").PlanTier;

/**
 * The tiers Stripe can actually SELL — the possible non-null results of
 * {@link planForPriceId}. FREE is absent because it is a computed terminal
 * state, not a product (spec Q17); ADMIN because it is operator-granted.
 */
export type SellablePlan = "LITE" | "PRO" | "MAX";

/**
 * LEGACY price ids — when prices rotate (e.g. the 2026-07 raise, and the
 * 2026-07-31 V2 restructure to $49/$129/$349), existing subscribers keep
 * renewing on the OLD Stripe prices. Move the retired ids into these
 * comma-separated env vars so webhooks/plan-sync keep mapping those renewals to
 * the right tier instead of alerting "unmapped price id".
 *
 * ⚠️ THIS IS THE MECHANISM THAT PROTECTS EXISTING SUBSCRIBERS ACROSS THE V2
 * PRICE CHANGE. The owner's decision was explicitly "no migration of existing
 * users": nobody is re-billed and nobody is moved. A creator still renewing on
 * the retired $69 Pro price or the $99 Max price MUST keep resolving to PRO /
 * MAX. Two independent things make that true, and both are tested in
 * lib/__tests__/stripe-legacy-price-ids.test.ts:
 *   1. the retired ids listed in STRIPE_PRICE_LEGACY_PRO / _MAX still match
 *      here, and
 *   2. `planForPriceId` checks PRO and MAX **before** LITE, so introducing a
 *      LITE price cannot capture an id that belongs to another tier.
 * Adding a new tier is exactly when this silently breaks, so it is asserted
 * rather than assumed.
 */
function parseLegacyIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
const LEGACY_LITE_IDS = parseLegacyIds(process.env.STRIPE_PRICE_LEGACY_LITE);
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
 * Explicit allowlist: is this Stripe price id a self-serve LITE, PRO or MAX
 * PLAN price — current OR retired (see LEGACY_*_IDS)? This is the "legacy tier"
 * a managed-service approvee is leaving behind. It resolves through
 * `planForPriceId`, so it returns:
 *   - true  for any live/legacy LITE, PRO or MAX price id;
 *   - false for the VA-warmup ADD-ON price ids, any unmapped id (which now
 *            includes the retired Ultra price ids — see planForPriceId), and an
 *            empty/unset env id.
 *
 * LITE was added to this allowlist with the tier (2026-07-31). It is a
 * self-serve PLAN subscription like the other two, so a managed-service
 * approvee arriving from LITE must have it cancelled for the same reason — the
 * alternative is double-billing them alongside their managed fulfilment.
 *
 * Used by the managed-service approve flow's legacy-sub cancel to build an
 * EXPLICIT price allowlist instead of defining "legacy" as "anything that isn't
 * warmup" — so it can never cancel the warmup add-on or an unrelated
 * subscription that happens to sit on the customer.
 */
export function isLegacyPlanPriceId(
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  return planForPriceId(priceId) !== null;
}

export function planForPriceId(priceId: string): SellablePlan | null {
  // Empty env → empty id; never match a real Stripe price against "".
  if (!priceId) return null;
  // ⚠️ ORDER IS LOAD-BEARING: PRO and MAX are resolved BEFORE LITE.
  // Every id belongs to exactly one tier, so order cannot matter for correctly
  // configured env — but a MISCONFIGURATION (the same id pasted into
  // STRIPE_LITE_PRICE_MONTHLY and STRIPE_PRICE_MONTHLY, a copy-paste when the
  // V2 prices were created in the Stripe dashboard) resolves to the HIGHER
  // tier. That fails toward honouring what an existing subscriber already pays
  // for rather than silently demoting them to Lite. Do not reorder.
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
  if (
    priceId === PLANS.LITE.monthlyPriceId ||
    priceId === PLANS.LITE.yearlyPriceId ||
    LEGACY_LITE_IDS.includes(priceId)
  ) {
    return "LITE";
  }
  // The legacy Ultra price ids (STRIPE_ULTRA_PRICE_ID /
  // STRIPE_ULTRA_YEARLY_PRICE_ID) used to map here. Spec Q17 deleted the tier,
  // so an unrecognised price id now falls through to `null` — which every caller
  // already handles as "not one of our plans". Those env vars are unset in every
  // environment and their Stripe prices were never self-serve (Ultra was
  // apply-approved), so nothing that could reach this function loses a mapping.
  return null;
}
