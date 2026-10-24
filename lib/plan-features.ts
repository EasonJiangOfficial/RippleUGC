/**
 * Shared plan comparison contract — THE SINGLE SOURCE OF TRUTH for plan limits.
 *
 * `PLAN_LIMITS` here (lower-case keys, frontend-friendly) is canonical. The
 * backend enforcement module (lib/plan.ts) re-exports these same objects under
 * upper-case plan keys, so the marketed limits and the enforced limits can
 * never drift (lib/__tests__/plan-limits-agree.test.ts asserts the two agree).
 *
 * ═══ OWNER, 2026-10-21: "Old plans exactly"; 2026-10-23: THE NEW LITE ════════
 * Boosted posting has ended (the partner discontinued its service). The tiers
 * on sale are LITE, PRO and MAX. Owner, 2026-10-23: *"there should be a lite
 * plan for $29 they get 1 ugc deal 5 posts a day, up the pro to 20 posts a
 * day and get rid of credits"*:
 *
 *   LITE  1 UGC deal  ·  5 posts a day · 1 view refresh a day
 *   PRO   3 UGC deals · 20 posts a day · 3 view refreshes a day
 *   MAX  10 UGC deals · 40 posts a day · 5 view refreshes a day
 *
 * The Lite subscribers who paid before that change keep the old Lite caps
 * (owner, asked, "1. A"): {@link LEGACY_LITE_LIMITS}, flagged per user by
 * `User.liteLegacyLimits` and resolved by `planLimitsFor` (lib/plan.ts).
 *
 * FREE is the internal lapsed state (spec Q17: a "computed terminal state, NOT
 * a purchasable tier") and keeps a row because `canCreatePost` /
 * `canCreateCampaign` must still resolve limits for it. It is not listed in
 * `SOLD_TIERS` (lib/pricing-display.ts), which is what every pricing surface
 * iterates.
 *
 * NO ROW IN THIS TABLE STATES A CREDIT COUNT (owner, 2026-10-23: *"Just offer
 * editing services for Pro and Max. Don't offer any credits."*). The editing
 * row says "Video editing done for you".
 *
 * ⛔ THESE ARE CREATION-TIME CAPS. A creator already above a cap keeps every
 * deal and every scheduled post. `canCreateCampaign` and `canCreatePost`
 * (lib/plan.ts) refuse only the NEXT one.
 */

import type { PlanTier } from "@/lib/plan-tiers";

// Aliased to the ONE canonical union (lib/plan-tiers.ts). `import type` only,
// so nothing from @prisma/client reaches the client bundles importing this.
export type { PlanTier } from "@/lib/plan-tiers";
export type Plan = import("@/lib/plan-tiers").PlanTier;

/** One row of the MARKETED comparison table; one column per `SOLD_TIERS` tier. */
export interface PlanFeature {
  feature: string;
  /** Back-compat alias for existing pricing surfaces. */
  name: string;
  lite: string | boolean;
  pro: string | boolean;
  max: string | boolean;
}

export interface PlanLimit {
  campaigns: number;
  postsPerDay: number;
  refreshesPerDay: number;
}

export const PLAN_LIMITS = {
  free: {
    campaigns: 1,
    postsPerDay: 3,
    // Daily view refresh is a PAID feature: the refresh entry points hardcode
    // a cap of 0 for FREE, and this marketed number mirrors that enforced 0.
    refreshesPerDay: 0,
  },
  /**
   * LITE — $29 a month (owner, 2026-10-23): 1 UGC deal, 5 posts a day and 1
   * view refresh a day. The refresh cap is enforced from this constant (there
   * is no `maxLiteRefreshes` settings column), so it may not drift.
   */
  lite: {
    campaigns: 1,
    postsPerDay: 5,
    refreshesPerDay: 1,
  },
  /** PRO — the pre-V2 deals and refreshes; 20 posts a day (owner, 2026-10-23: "up the pro to 20 posts a day"). */
  pro: {
    campaigns: 3,
    postsPerDay: 20,
    refreshesPerDay: 3,
  },
  /** MAX — the pre-V2 numbers, owner 2026-10-21: "Old plans exactly". */
  max: {
    campaigns: 10,
    postsPerDay: 40,
    refreshesPerDay: 5,
  },
} as const satisfies Record<"free" | "lite" | "pro" | "max", PlanLimit>;

/**
 * THE OLD LITE CAPS, for the Lite subscribers who paid before 2026-10-23
 * (owner, asked "keep their price and old limits", answered "1. A"). Measured
 * 2026-10-23: 22 users on LITE with a Stripe subscription. They are flagged
 * once by `prisma/migrations/20261024000300_lite_legacy_limits` and nobody is
 * flagged after it, so a new Lite subscriber always gets `PLAN_LIMITS.lite`.
 * The flag only counts while the user is on LITE.
 */
export const LEGACY_LITE_LIMITS = {
  campaigns: 3,
  postsPerDay: 40,
  refreshesPerDay: 1,
} as const satisfies PlanLimit;

/**
 * `false`: LITE's posts-a-day cap is an owner number, not a fail-closed floor.
 * Documentation with a type; nothing branches on it.
 */
export const LITE_LIMITS_ARE_PROVISIONAL = false;

/** `Infinity` would print the word "Infinity" in a template, so it reads "Unlimited". */
function campaignsCell(count: number): string {
  // A BARE NUMBER: `/pricing` composes `${row.name}: ${cell}`, and the row
  // header already says "UGC Deals".
  return count === Infinity ? "Unlimited" : String(count);
}

/**
 * The posts-per-day row's name. The export keeps its old name because the
 * pricing pages key their info icon off it.
 */
export const NON_PHONE_POSTING_FEATURE = "Posts per day";

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    name: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // DERIVED from PLAN_LIMITS, so a cap change moves the table on its own.
    feature: "UGC Deals",
    name: "UGC Deals",
    lite: campaignsCell(PLAN_LIMITS.lite.campaigns),
    pro: campaignsCell(PLAN_LIMITS.pro.campaigns),
    max: campaignsCell(PLAN_LIMITS.max.campaigns),
  },
  {
    // The Ripple editor pool is PRO/MAX (`isEditRequestEligiblePlan`,
    // lib/editor/requests.ts). Owner, 2026-09-04: *"Editing is only included in
    // the Pro and Max plans"*. A creator with an ASSIGNED editor can hand off
    // on any plan; that is an assignment, not a plan feature, so it is not a
    // column here.
    feature: "Video editing done for you",
    name: "Video editing done for you",
    lite: false,
    pro: true,
    max: true,
  },
  {
    feature: NON_PHONE_POSTING_FEATURE,
    name: NON_PHONE_POSTING_FEATURE,
    lite: `${PLAN_LIMITS.lite.postsPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.postsPerDay} / day`,
    max: `${PLAN_LIMITS.max.postsPerDay} / day`,
  },
  {
    feature: "Daily view refreshes",
    name: "Daily view refreshes",
    lite: `${PLAN_LIMITS.lite.refreshesPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.refreshesPerDay} / day`,
    max: `${PLAN_LIMITS.max.refreshesPerDay} / day`,
  },
  {
    // Gated by `requireSoftwareFeatureUser` (admits LITE) on the Drive routes.
    feature: "Google Drive batch auto-import",
    name: "Google Drive batch auto-import",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // PRO+ since 2026-09-03 (owner: *"limit the inspiration page to pro and
    // max plan no lite"*). Gate: `requireInspirationUser()` → INSPIRATION_PLANS.
    feature: "Video inspiration scraper",
    name: "Video inspiration scraper",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // MAX-only since 2026-08-31 (owner: *"allow the new pro plan to have the
    // inspiration page but don't allow them to have the ripple agent"*).
    // Gate: `requireResearchAgentUser()` → RESEARCH_AGENT_PLANS.
    feature: "Research agent",
    name: "Research agent",
    lite: false,
    pro: false,
    max: true,
  },
  {
    // Two gates move together: the setup route and the sessionless send path
    // (lib/messaging/feedback.ts). Both admit LITE.
    feature: "Auto-feedback via Discord & Slack",
    name: "Auto-feedback via Discord & Slack",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // Included free on EVERY plan since 2026-08-08 (lib/portfolio/entitlement.ts).
    feature: "Creator portfolio website",
    name: "Creator portfolio website",
    lite: true,
    pro: true,
    max: true,
  },
] as const;
