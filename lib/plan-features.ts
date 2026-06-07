/**
 * Shared plan comparison contract.
 *
 * The backend enforces these numeric limits in lib/plan.ts. This lower-case
 * export is kept frontend-friendly for pricing and trial-decision surfaces.
 */

export type Plan = "FREE" | "PRO" | "MAX" | "ADMIN";

export interface PlanFeature {
  feature: string;
  /** Back-compat alias for existing pricing surfaces. */
  name: string;
  free: string | boolean;
  pro: string | boolean;
  max: string | boolean;
}

export const PLAN_LIMITS = {
  free: {
    campaigns: 1,
    postsPerDay: 3,
    refreshesPerDay: 1,
    warmupsPerDay: 0,
  },
  pro: {
    campaigns: 3,
    postsPerDay: 10,
    refreshesPerDay: 3,
    warmupsPerDay: 10,
  },
  max: {
    campaigns: 10,
    postsPerDay: 30,
    refreshesPerDay: 5,
    warmupsPerDay: 25,
  },
} as const;

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok & YouTube",
    name: "Schedule & auto-post to Instagram, TikTok & YouTube",
    free: true,
    pro: true,
    max: true,
  },
  {
    feature: "Campaigns",
    name: "Campaigns",
    free: `${PLAN_LIMITS.free.campaigns} campaign`,
    pro: `${PLAN_LIMITS.pro.campaigns} campaigns`,
    max: `${PLAN_LIMITS.max.campaigns} campaigns`,
  },
  {
    feature: "Posts per day",
    name: "Posts per day",
    free: `${PLAN_LIMITS.free.postsPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.postsPerDay} / day`,
    max: `${PLAN_LIMITS.max.postsPerDay} / day`,
  },
  {
    feature: "Daily view refreshes",
    name: "Daily view refreshes",
    free: `${PLAN_LIMITS.free.refreshesPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.refreshesPerDay} / day`,
    max: `${PLAN_LIMITS.max.refreshesPerDay} / day`,
  },
  {
    feature: "Auto-warmups",
    name: "Auto-warmups",
    free: false,
    pro: `${PLAN_LIMITS.pro.warmupsPerDay} / day`,
    max: `${PLAN_LIMITS.max.warmupsPerDay} / day`,
  },
  {
    feature: "Google Drive batch auto-import",
    name: "Google Drive batch auto-import",
    free: false,
    pro: true,
    max: true,
  },
  {
    feature: "Video inspiration scraper",
    name: "Video inspiration scraper",
    free: false,
    pro: true,
    max: true,
  },
  {
    feature: "Research agent",
    name: "Research agent",
    free: false,
    pro: false,
    max: true,
  },
  {
    feature: "Auto-feedback via Discord & Slack",
    name: "Auto-feedback via Discord & Slack",
    free: false,
    pro: true,
    max: true,
  },
  {
    // Portfolio Maker is a standalone $50 one-time product for Free/Pro, but
    // it's included free for Max (and Admin) — see lib/portfolio/entitlement.ts.
    feature: "Creator portfolio website",
    name: "Creator portfolio website",
    free: "$50 one-time",
    pro: "$50 one-time",
    max: "Included free",
  },
] as const;
