/**
 * Centralized DISPLAY pricing for the pricing + trial-decision surfaces.
 *
 * IMPORTANT: these are display-only numbers. The actual charge comes from
 * Stripe via the price IDs mapped in lib/stripe.ts — the checkout route
 * sends { tier, interval } and Stripe bills the real amount. Keep these in
 * sync with the Stripe dashboard prices.
 *
 * Confirmed by product (2026-07-02 price raise):
 *   - Pro   monthly  $69
 *   - Pro   yearly   $49/mo  ($588/yr)
 *   - Max   monthly  $99
 *   - Max   yearly   $79/mo  ($948/yr)
 */
import { PLAN_LIMITS } from "./plan-features";
import { PLANS } from "./stripe";

export interface TierDisplayPrice {
  monthly: number;
  /** Effective per-month price when billed yearly. */
  yearlyMonthly: number;
  /** Total charged once per year. */
  yearlyTotal: number;
}

export const PRICING: Record<"pro" | "max", TierDisplayPrice> = {
  pro: { monthly: 69, yearlyMonthly: 49, yearlyTotal: 588 },
  max: { monthly: 99, yearlyMonthly: 79, yearlyTotal: 948 },
};

/**
 * Real monthly revenue (whole dollars) a user's current subscription
 * represents — matches the Stripe price id when one is set (so an annual
 * plan is correctly normalized to its per-month figure), else falls back to
 * the plan tier's list monthly price. $0 for FREE/ULTRA/ADMIN (ULTRA/ADMIN
 * are operator-granted, not self-serve billed).
 *
 * Single source of truth — originally lived in app/api/admin/route.ts (the
 * Stats-tab leaderboard); moved here so lib/admin/costs-per-user.ts (the cost
 * dashboard) can share it without importing a route module.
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
    default:
      if (user.plan === "PRO") return PRICING.pro.monthly;
      if (user.plan === "MAX") return PRICING.max.monthly;
      return 0;
  }
}

/**
 * Pricing surfaces frame subscriptions in UGC videos, not dollars: a UGC
 * video runs ~$25, so "Max = 4 UGC videos/mo" (owner directive 2026-07-02).
 */
export const UGC_VIDEO_RATE = 25;

/** Whole-video equivalent of a monthly price ("$99 ≈ 4 UGC videos"). */
export function vidsForPrice(monthlyPrice: number): number {
  return Math.max(1, Math.round(monthlyPrice / UGC_VIDEO_RATE));
}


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

function campaignLabel(count: number): string {
  return count === 1 ? "1 campaign" : `${count} campaigns`;
}

/** Max subscribers jump the queue when applying for managed Ultra. */
export const MAX_ULTRA_WAITLIST_PRIORITY =
  "Max members are prioritized on the Ultra waitlist.";

/** Short taglines shown under plan names on decide + landing surfaces. */
export const PLAN_CARD_TAGLINES: Record<"free" | "pro" | "max", string> = {
  free: "Essentials only — no inspiration or research agent.",
  pro: "For creators scaling real output.",
  max: "Maximum reach & the AI research agent.",
};

/** Three bullet highlights per tier — derived from PLAN_LIMITS. */
export const PLAN_CARD_HIGHLIGHTS: Record<
  "free" | "pro" | "max",
  readonly string[]
> = {
  free: [
    campaignLabel(PLAN_LIMITS.free.campaigns),
    `${PLAN_LIMITS.free.postsPerDay} posts / day`,
    "Manual upload only",
  ],
  pro: [
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.postsPerDay} posts / day`,
    "Video inspiration scraper",
  ],
  max: [
    campaignLabel(PLAN_LIMITS.max.campaigns),
    `${PLAN_LIMITS.max.postsPerDay} posts / day`,
    "AI research agent",
  ],
};

/** Full included-feature lists for landing pricing cards. */
export const PLAN_LANDING_INCLUDED: Record<
  "free" | "pro" | "max",
  readonly string[]
> = {
  free: [
    `${PLAN_LIMITS.free.postsPerDay} video uploads per day`,
    campaignLabel(PLAN_LIMITS.free.campaigns),
    `${PLAN_LIMITS.free.refreshesPerDay} view refresh per day`,
    "Manual upload only",
  ],
  pro: [
    `${PLAN_LIMITS.pro.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes per day`,
    "Google Drive batch import",
    "Video inspiration scraper",
  ],
  max: [
    `${PLAN_LIMITS.max.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.max.campaigns),
    `${PLAN_LIMITS.max.refreshesPerDay} view refreshes per day`,
    "Video inspiration scraper",
    "AI research agent",
    "Priority support",
  ],
};

/** Features explicitly absent on the Free tier (landing card footer). */
export const PLAN_LANDING_NOT_INCLUDED_FREE = [
  "Google Drive batch import",
  "Video inspiration scraper",
  "Research agent",
] as const;
