/**
 * SERVER-ONLY revenue helper — split out of lib/pricing-display.ts (PR #898 N6).
 *
 * `monthlyRevenueForSubscription` needs the Stripe price-id map (`PLANS` from
 * lib/stripe.ts), and lib/stripe.ts imports the `stripe` SDK + instantiates a
 * client at module load. Keeping this function in pricing-display.ts pulled that
 * whole SDK into every CLIENT bundle that imports the display helpers
 * (app/page.tsx, app/pricing/*, components/*). This function is used ONLY
 * server-side (app/api/admin/route.ts, lib/admin/costs-per-user.ts), so moving it
 * here — and dropping the `./stripe` import from pricing-display — keeps the
 * Stripe SDK out of client bundles while the pure display helpers stay shared.
 *
 * Do NOT import this module from any client component — it transitively loads the
 * Stripe SDK. Import the display-only constants/helpers from lib/pricing-display
 * instead.
 */
import { MONTHS_PER_YEAR, PRICING } from "./pricing-display";
import { PLANS } from "./stripe";

/**
 * WHERE a monthly-revenue figure came from — so no surface can render a GUESS
 * with the same authority as a known amount.
 *
 *   - "recorded-amount": `User.stripePriceAmountCents` — the amount Stripe
 *     actually bills, copied off the subscription's price. EXACT, and the only
 *     answer that survives a price rotation.
 *   - "list-price": the subscription sits on one of the SIX CURRENT price ids,
 *     so the tier's list price is the amount by construction. EXACT.
 *   - "list-price-estimate": we do NOT know. The row has no recorded amount and
 *     its price id is absent or RETIRED, so all we can offer is the tier's
 *     current list price — which, for a grandfathered subscriber, is the wrong
 *     number by design (spec P4 keeps them on the old price forever).
 *   - "none": no revenue basis at all ($0 tiers).
 */
export type RevenueBasis =
  | "recorded-amount"
  | "list-price"
  | "list-price-estimate"
  | "none";

export interface MonthlyRevenueDetail {
  /** Monthly-equivalent revenue in whole/decimal DOLLARS. */
  amount: number;
  basis: RevenueBasis;
}

/** Everything a revenue figure can be derived from. The amount fields are
 *  optional so existing 2-field call sites keep compiling unchanged. */
export interface RevenueSubscriptionInput {
  plan: string;
  stripePriceId: string | null;
  /** Real billed amount in the smallest currency unit. Null = UNKNOWN, not 0. */
  stripePriceAmountCents?: number | null;
  /** "month" | "year" — interval of `stripePriceAmountCents`. */
  stripePriceInterval?: string | null;
}

/** Tier list price for a plan, or null when the tier books no revenue. */
function listPriceForPlan(plan: string): number | null {
  if (plan === "PRO") return PRICING.pro.monthly;
  if (plan === "MAX") return PRICING.max.monthly;
  if (plan === "LITE") return PRICING.lite.monthly;
  return null;
}

/**
 * Monthly-equivalent dollars for a RECORDED Stripe amount. A yearly price is
 * spread over 12 months and rounded to CENTS, exactly as `annualise` does for
 * the list prices — so a recorded $3,490/yr and the MAX yearly list price both
 * report $290.83 rather than differing in the last cent.
 *
 * Returns null when the pair is unusable (not recorded, negative, or an
 * interval we do not model) so the caller falls through to a LABELLED estimate
 * instead of silently booking a wrong number.
 */
function monthlyFromRecordedAmount(
  cents: number | null | undefined,
  interval: string | null | undefined,
): number | null {
  // `== null` catches null AND undefined but NOT 0 — a genuinely recorded $0
  // (a 100%-off comped subscription) is real information and must be kept.
  if (cents == null || !Number.isFinite(cents) || cents < 0) return null;
  const normalized = (interval ?? "month").toLowerCase();
  if (normalized === "month") return cents / 100;
  if (normalized === "year") return Math.round(cents / MONTHS_PER_YEAR) / 100;
  // Unmodelled interval (week/day, or a custom `interval_count`): refuse to
  // guess. Better a visible estimate than a confident wrong division.
  return null;
}

/**
 * Real monthly revenue a user's current subscription represents, WITH the
 * provenance of that figure.
 *
 * Preference order — most authoritative first:
 *   1. the amount Stripe actually bills (`stripePriceAmountCents`),
 *   2. the tier list price when the price id is one of the SIX CURRENT ids,
 *   3. the tier list price as a flagged ESTIMATE — LAST RESORT.
 *
 * $0 for FREE/ADMIN (operator-granted, never self-serve billed).
 *
 * ⚠️ THE DEFECT THIS SPLIT EXISTS TO END (admin cost/revenue, 2026-08).
 * This function used to be a bare switch over the six current price ids with a
 * `default:` that returned the tier's CURRENT list price. Every grandfathered
 * subscriber lands in that default — spec P4 ("No migration of existing users")
 * deliberately leaves them renewing on RETIRED price ids, which the switch does
 * not match. An early-bird MAX subscriber paying $49/mo was therefore reported
 * as $349/mo, on both the per-user cost table and the platform MRR total, with
 * the per-user margin computed off that inflated figure.
 *
 * The fallback is KEPT (there is nothing better to show, and a blank cell is
 * useless to an admin) but it is no longer ANONYMOUS: callers get
 * "list-price-estimate" and must render it as an estimate. `STRIPE_PRICE_LEGACY_*`
 * maps a retired id to a TIER and carries no amount, so the exact figure for an
 * existing legacy row is genuinely unknowable in-process until the Stripe
 * backfill populates `stripePriceAmountCents`. Do NOT hardcode historical
 * prices here to paper over that — a confident wrong number is the bug.
 */
export function monthlyRevenueDetail(
  user: RevenueSubscriptionInput,
): MonthlyRevenueDetail {
  // 1. What Stripe actually bills. Beats every list price, including for a
  //    subscriber who IS on a current price id (a coupon/legacy amount wins).
  const recorded = monthlyFromRecordedAmount(
    user.stripePriceAmountCents,
    user.stripePriceInterval,
  );
  if (recorded !== null) return { amount: recorded, basis: "recorded-amount" };

  // 2. A CURRENT price id — the list price is the billed amount by construction.
  switch (user.stripePriceId) {
    case PLANS.PRO.monthlyPriceId:
      return { amount: PRICING.pro.monthly, basis: "list-price" };
    case PLANS.PRO.yearlyPriceId:
      return { amount: PRICING.pro.yearlyMonthly, basis: "list-price" };
    case PLANS.MAX.monthlyPriceId:
      return { amount: PRICING.max.monthly, basis: "list-price" };
    case PLANS.MAX.yearlyPriceId:
      return { amount: PRICING.max.yearlyMonthly, basis: "list-price" };
    case PLANS.LITE.monthlyPriceId:
      return { amount: PRICING.lite.monthly, basis: "list-price" };
    case PLANS.LITE.yearlyPriceId:
      return { amount: PRICING.lite.yearlyMonthly, basis: "list-price" };
  }

  // 3. Unknown: no recorded amount, and a missing or RETIRED price id. Show the
  //    tier's list price but SAY it is an estimate.
  const listPrice = listPriceForPlan(user.plan);
  if (listPrice === null) return { amount: 0, basis: "none" };
  return { amount: listPrice, basis: "list-price-estimate" };
}

/**
 * Monthly revenue in dollars, provenance discarded.
 *
 * Kept as the compatibility shim for callers that only sum money (the Stats-tab
 * MRR reduce). Any surface that DISPLAYS a per-user figure should call
 * {@link monthlyRevenueDetail} instead and render the basis — otherwise a
 * grandfathered subscriber's list-price estimate reads as a fact.
 *
 * Single source of truth — originally lived in app/api/admin/route.ts (the
 * Stats-tab leaderboard), then lib/pricing-display.ts; moved here so the
 * Stripe-price dependency stays server-only (see the module header).
 */
export function monthlyRevenueForSubscription(
  user: RevenueSubscriptionInput,
): number {
  return monthlyRevenueDetail(user).amount;
}
