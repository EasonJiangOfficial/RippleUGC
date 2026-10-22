/**
 * Shared plan comparison contract — THE SINGLE SOURCE OF TRUTH for plan limits.
 *
 * `PLAN_LIMITS` here (lower-case keys, frontend-friendly) is canonical. The
 * backend enforcement module (lib/plan.ts) re-exports these same objects under
 * upper-case plan keys, so the marketed limits and the enforced limits can
 * never drift (lib/__tests__/plan-limits-agree.test.ts asserts the two agree).
 *
 * ═══ OWNER, 2026-10-21: "Old plans exactly" ═══════════════════════════════
 * Boosted posting has ended (the partner discontinued its service). The tiers
 * on sale are PRO and MAX again, with the pre-V2 limits (commit 5280b18a0):
 *
 *   PRO   3 UGC deals · 10 posts a day · 3 view refreshes a day
 *   MAX  10 UGC deals · 40 posts a day · 5 view refreshes a day
 *
 * LITE is OFF SALE. Its row is unchanged, so an existing LITE subscriber keeps
 * the limits they pay for until they switch plan. FREE is the internal lapsed
 * state (spec Q17: a "computed terminal state, NOT a purchasable tier") and
 * keeps a row because `canCreatePost` / `canCreateCampaign` must still resolve
 * limits for it. Neither LITE nor FREE is listed in `SOLD_TIERS`
 * (lib/pricing-display.ts), which is what every pricing surface iterates.
 *
 * ⛔ THESE ARE CREATION-TIME CAPS. A creator already above a cap keeps every
 * deal and every scheduled post. `canCreateCampaign` and `canCreatePost`
 * (lib/plan.ts) refuse only the NEXT one.
 */

import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import type { PlanTier } from "@/lib/plan-tiers";

// Aliased to the ONE canonical union (lib/plan-tiers.ts). `import type` only,
// so nothing from @prisma/client reaches the client bundles importing this.
export type { PlanTier } from "@/lib/plan-tiers";
export type Plan = import("@/lib/plan-tiers").PlanTier;

/**
 * One row of the MARKETED comparison table. The `lite` column stays so an
 * existing LITE subscriber's own plan can still be described; the pricing
 * surfaces render only the `SOLD_TIERS` columns.
 */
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
   * LITE — OFF SALE since 2026-10-21, kept for its existing subscribers.
   * Unchanged: 3 UGC deals (owner, 2026-09-02), 40 posts a day (owner,
   * 2026-08-08) and 1 view refresh a day. The refresh cap is enforced from
   * this constant (there is no `maxLiteRefreshes` settings column), so it may
   * not drift.
   */
  lite: {
    campaigns: 3,
    postsPerDay: 40,
    refreshesPerDay: 1,
  },
  /** PRO — the pre-V2 numbers, owner 2026-10-21: "Old plans exactly". */
  pro: {
    campaigns: 3,
    postsPerDay: 10,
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
 * `false`: LITE's posts-a-day cap is an owner number, not a fail-closed floor.
 * Documentation with a type; nothing branches on it.
 */
export const LITE_LIMITS_ARE_PROVISIONAL = false;

/**
 * What one Ripple-pool edit costs, in credits. Read off the live rate table,
 * never re-typed. Credits pay for editing and nothing else (owner,
 * 2026-10-21: "Editing only").
 */
const EDIT_CREDITS = priceCredits("EDIT");

/** `Infinity` would print the word "Infinity" in a template, so it reads "Unlimited". */
function campaignsCell(count: number): string {
  // A BARE NUMBER: `/pricing` composes `${row.name}: ${cell}`, and the row
  // header already says "UGC Deals".
  return count === Infinity ? "Unlimited" : String(count);
}

/**
 * The monthly credit allotment cell. `false` for LITE: LITE is outside the
 * credit system (lib/credits/plans.ts has no LITE key), and "0 credits" would
 * model it as an empty balance. DERIVED from the allotment record, so it can
 * never drift from what the ledger grants.
 */
function creditsCell(tier: "LITE" | "PRO" | "MAX"): string | boolean {
  const allotment = MONTHLY_CREDIT_ALLOTMENT[tier as "PRO" | "MAX"];
  if (allotment === undefined) return false;
  return `${allotment} credits / month`;
}

/**
 * The posting sentence for every pricing surface, WITHOUT the credit clause.
 * The UGC deal wizard renders it to a creator outside the credit system (LITE),
 * who must never be shown credit copy.
 */
export const PLAN_RAILS_SUMMARY_NO_CREDITS = "Posting is free on every plan.";

/**
 * The full sentence: posting is free, credits are for editing only. The
 * landing catalogue (`plan.railsSummary`, all five locales) carries this exact
 * English string — lib/i18n/__tests__/landing-pricing-copy-matches-source.test.ts.
 */
export const PLAN_RAILS_SUMMARY = `${PLAN_RAILS_SUMMARY_NO_CREDITS} Credits are only for editing.`;

/** Hover copy on the `i` next to the posts-per-day row. */
export const PLAN_RAILS_TIP =
  "Ripple posts to the accounts you connect, on your schedule. Posting never costs credits.";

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
    feature: "Video editing done for you (auto-editing and editor requests)",
    name: "Video editing done for you (auto-editing and editor requests)",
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
    // Credits are for editing only (owner, 2026-10-21). The unit is the rate
    // table's EDIT price; the cells are the ledger's allotments.
    feature: `Credits for editing (${EDIT_CREDITS} per video)`,
    name: `Credits for editing (${EDIT_CREDITS} per video)`,
    lite: creditsCell("LITE"),
    pro: creditsCell("PRO"),
    max: creditsCell("MAX"),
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
