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
 *   - Pro   yearly   $19/mo  ($228/yr)
 *   - Max   monthly  $49
 *   - Max   yearly   $39/mo  ($468/yr)
 */
import { PLAN_LIMITS } from "./plan-features";

export interface TierDisplayPrice {
  monthly: number;
  /** Effective per-month price when billed yearly. */
  yearlyMonthly: number;
  /** Total charged once per year. */
  yearlyTotal: number;
}

export const PRICING: Record<"pro" | "max", TierDisplayPrice> = {
  pro: { monthly: 29, yearlyMonthly: 19, yearlyTotal: 228 },
  max: { monthly: 49, yearlyMonthly: 39, yearlyTotal: 468 },
};

/**
 * Post-launch "anchor" prices, shown struck-through next to the live
 * early-bird prices on every pricing surface (landing #pricing, /pricing,
 * /pricing/decide). Display-only — nothing ever bills these numbers.
 *
 * Confirmed by product: Pro goes to $49/mo, Max to $79/mo after launch.
 * The yearly presentation mirrors how the live prices are presented:
 * yearly billing takes $10 off the per-month rate (29→19, 49→39), so the
 * anchors do the same (49→39, 79→69) and yearlyTotal = yearlyMonthly × 12.
 */
export const ANCHOR_PRICING: Record<"pro" | "max", TierDisplayPrice> = {
  pro: { monthly: 49, yearlyMonthly: 39, yearlyTotal: 468 },
  max: { monthly: 79, yearlyMonthly: 69, yearlyTotal: 828 },
};

/**
 * Earning-potential estimate shown on the pricing cards + landing page.
 *
 * Model (confirmed by product — "reinvest saved time"):
 *   RippleUGC automates upload + cross-platform posting,
 *   saving ~15 min per video. Filming + editing a video takes ~under an hour.
 *   The time you save is reinvested into producing MORE videos, each paying
 *   ~$40 (a realistic entry UGC rate).
 *
 * Base volume = (campaigns/brands on the plan) × 3 videos/brand/day, capped
 * at the plan's daily post limit (CANONICAL PLAN_LIMITS: Free 1/3, Pro 3/10,
 * Max 10/30). Yields roughly $500 (Free) / $1,500 (Pro) / $5,000 (Max) per
 * month. All figures are rough, conservative "up to" estimates — payPerVideo
 * kept deliberately low so the headline isn't over-promising.
 */
export const EARNINGS_ASSUMPTIONS = {
  videosPerBrandPerDay: 3,
  filmMinutesPerVideo: 54,
  /** Upload + cross-posting time RippleUGC removes per video. */
  minutesSavedPerVideo: 15,
  payPerVideo: 20,
  daysPerMonth: 30,
} as const;

export interface PlanEarnings {
  /** Brands (campaigns) the plan allows. */
  brands: number;
  /** Videos/day after capping campaigns×3 at the daily post limit. */
  videosPerDay: number;
  hoursSavedPerMonth: number;
  /** Extra videos you can film with the reclaimed time, per month. */
  extraVideosPerMonth: number;
  /** Additional monthly earning potential, in whole dollars. */
  monthlyEarnings: number;
}

export function computePlanEarnings(plan: "free" | "pro" | "max"): PlanEarnings {
  const limits = PLAN_LIMITS[plan];
  const a = EARNINGS_ASSUMPTIONS;
  const brands = limits.campaigns;
  const videosPerDay = Math.min(
    brands * a.videosPerBrandPerDay,
    limits.postsPerDay,
  );
  const minutesSavedPerMonth =
    videosPerDay * a.minutesSavedPerVideo * a.daysPerMonth;
  const hoursSavedPerMonth = Math.round(minutesSavedPerMonth / 60);
  const extraVideosPerMonth = Math.round(
    minutesSavedPerMonth / a.filmMinutesPerVideo,
  );
  const monthlyEarnings = extraVideosPerMonth * a.payPerVideo;
  return {
    brands,
    videosPerDay,
    hoursSavedPerMonth,
    extraVideosPerMonth,
    monthlyEarnings,
  };
}

/** "$23,625" — whole-dollar USD with thousands separators, no cents. */
export function formatUSD(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}
