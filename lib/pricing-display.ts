/**
 * Centralized DISPLAY pricing for the pricing + trial-decision surfaces.
 *
 * IMPORTANT: these are display-only numbers. The actual charge comes from
 * Stripe via the price IDs mapped in lib/stripe.ts — the checkout route
 * sends { tier, interval } and Stripe bills the real amount. Keep these in
 * sync with the Stripe dashboard prices.
 *
 * Confirmed by product:
 *   - Pro   monthly  $29
 *   - Max   monthly  $49
 *   - Max   yearly   $39/mo  ($468/yr)
 * ASSUMPTION (confirm against Stripe Pro-yearly price):
 *   - Pro   yearly   $23/mo  ($276/yr)   ← adjust here if Stripe differs
 */
export interface TierDisplayPrice {
  monthly: number;
  /** Effective per-month price when billed yearly. */
  yearlyMonthly: number;
  /** Total charged once per year. */
  yearlyTotal: number;
}

export const PRICING: Record<"pro" | "max", TierDisplayPrice> = {
  pro: { monthly: 29, yearlyMonthly: 23, yearlyTotal: 276 },
  max: { monthly: 49, yearlyMonthly: 39, yearlyTotal: 468 },
};
