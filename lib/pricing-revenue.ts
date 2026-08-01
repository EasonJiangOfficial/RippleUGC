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
import { PRICING } from "./pricing-display";
import { PLANS } from "./stripe";

/**
 * Real monthly revenue (whole dollars) a user's current subscription
 * represents — matches the Stripe price id when one is set (so an annual
 * plan is correctly normalized to its per-month figure), else falls back to
 * the plan tier's list monthly price. $0 for FREE/ULTRA/ADMIN (ULTRA/ADMIN
 * are operator-granted, not self-serve billed).
 *
 * Single source of truth — originally lived in app/api/admin/route.ts (the
 * Stats-tab leaderboard), then lib/pricing-display.ts; moved here so the
 * Stripe-price dependency stays server-only (see the module header).
 */
export function monthlyRevenueForSubscription(user: {
  plan: string;
  stripePriceId: string | null;
}): number {
  switch (user.stripePriceId) {
    case PLANS.PRO.monthlyPriceId:
      return PRICING.pro.monthly;
    case PLANS.PRO.yearlyPriceId:
      return PRICING.pro.yearlyMonthly;
    case PLANS.MAX.monthlyPriceId:
      return PRICING.max.monthly;
    case PLANS.MAX.yearlyPriceId:
      return PRICING.max.yearlyMonthly;
    case PLANS.LITE.monthlyPriceId:
      return PRICING.lite.monthly;
    case PLANS.LITE.yearlyPriceId:
      return PRICING.lite.yearlyMonthly;
    default:
      if (user.plan === "PRO") return PRICING.pro.monthly;
      if (user.plan === "MAX") return PRICING.max.monthly;
      if (user.plan === "LITE") return PRICING.lite.monthly;
      return 0;
  }
}
