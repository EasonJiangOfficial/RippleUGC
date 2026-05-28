/**
 * Centralized DISPLAY pricing for the pricing + trial-decision surfaces.
 *
 * IMPORTANT: these are display-only numbers. The actual charge comes from
 * Stripe via the price IDs mapped in lib/stripe.ts — the checkout route
 * sends { tier, interval } and Stripe bills the real amount. Keep these in
 * sync with the Stripe dashboard prices.
 *
 * Confirmed by product:
 *   - Pro   $29/mo (flat — same effective price monthly or yearly)
 *   - Max   monthly  $49
 *   - Max   yearly   $39/mo  ($468/yr)
 */
export interface TierDisplayPrice {
  monthly: number;
  /** Effective per-month price when billed yearly. */
  yearlyMonthly: number;
  /** Total charged once per year. */
  yearlyTotal: number;
}

export const PRICING: Record<"pro" | "max", TierDisplayPrice> = {
  pro: { monthly: 29, yearlyMonthly: 29, yearlyTotal: 348 },
  max: { monthly: 49, yearlyMonthly: 39, yearlyTotal: 468 },
};
