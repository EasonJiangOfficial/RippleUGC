/**
 * Free vs Pro feature comparison — the single source of truth.
 *
 * Derived from lib/plan.ts (the enforced limits) and
 * docs/maps/plan-gating.md (the gated features). The pricing decision page
 * renders this list so the comparison stays accurate instead of hand-waved.
 *
 * When a limit or gated feature changes in lib/plan.ts or plan-gating.md,
 * update this list to match.
 */

/** A single comparison row across the two tiers. */
export interface PlanFeature {
  /** Human-readable feature name. */
  name: string;
  /** What the Free tier gets — string for a value, false for "not included". */
  free: string | false;
  /** What the Pro tier gets — string for a value, true for "included". */
  pro: string | true;
}

/**
 * Numeric limits enforced in lib/plan.ts. Kept here as named constants so the
 * comparison rows and any tests reference the same numbers.
 */
export const PLAN_LIMITS = {
  free: {
    dailyUploads: 3,
    campaigns: 1,
    dailyRefreshes: 1,
  },
  pro: {
    dailyUploads: 30,
    campaigns: 5,
    // Pro daily view-refresh cap. Mirrors `SiteSettings.maxProRefreshes`
    // (default 3 — see prisma/schema.prisma + the 20260523_pro_refresh_cap_3
    // migration). Update both together if this number ever changes.
    dailyRefreshes: 3,
  },
} as const;

/**
 * The full Free vs Pro feature matrix. Every feature RippleUGC offers is
 * listed so the user sees exactly what each tier does and does not include.
 */
export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    name: "Schedule & auto-post to Instagram, TikTok & YouTube",
    free: "Included",
    pro: "Included",
  },
  {
    name: "Connect social accounts",
    free: "Included",
    pro: "Included",
  },
  {
    name: "Daily video uploads",
    free: `${PLAN_LIMITS.free.dailyUploads} / day`,
    pro: `${PLAN_LIMITS.pro.dailyUploads} / day`,
  },
  {
    name: "Campaigns",
    free: `${PLAN_LIMITS.free.campaigns} campaign`,
    pro: `${PLAN_LIMITS.pro.campaigns} campaigns`,
  },
  {
    name: "Daily view refreshes",
    free: `${PLAN_LIMITS.free.dailyRefreshes} / day`,
    pro: `${PLAN_LIMITS.pro.dailyRefreshes} / day`,
  },
  {
    name: "Performance dashboard & earnings tracking",
    free: "Included",
    pro: "Included",
  },
  {
    name: "Google Drive batch auto-import",
    free: false,
    pro: true,
  },
  {
    name: "Post planner templates",
    free: false,
    pro: true,
  },
  {
    name: "Video inspiration scraper",
    free: false,
    pro: true,
  },
  {
    name: "Inspiration Creators (trends, search & AI Ask)",
    free: false,
    pro: true,
  },
  {
    name: "Engagement scroll bot & account warmup",
    free: false,
    pro: true,
  },
  {
    name: "Auto-feedback via Discord & Slack",
    free: false,
    pro: true,
  },
  {
    name: "Priority support",
    free: false,
    pro: true,
  },
] as const;
