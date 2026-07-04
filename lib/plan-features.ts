/**
 * Shared plan comparison contract — THE SINGLE SOURCE OF TRUTH for plan limits.
 *
 * `PLAN_LIMITS` here (lower-case keys, frontend-friendly) is canonical. The
 * backend enforcement module (lib/plan.ts) re-exports these same numbers under
 * upper-case plan keys via `PLAN_LIMITS_BY_PLAN`, so the marketed limits and the
 * enforced limits can NEVER drift again (a test in lib/__tests__ asserts the two
 * modules agree).
 *
 * The numbers below are the values MARKETED to users on:
 *   - the landing pricing cards (app/page.tsx)
 *   - the post-trial decision page (app/pricing/decide)
 *   - the competitor comparison table (components/CompetitorComparisonTable.tsx)
 *   - docs/maps/plan-gating.md
 * i.e. Free 3 posts/1 campaign, Pro 10/3, Max 40/10. We deliver exactly what we
 * promise — never silently over- or under-deliver vs. the pricing page.
 */

export type Plan = "FREE" | "PRO" | "MAX" | "ULTRA" | "ADMIN";

export interface PlanFeature {
  feature: string;
  /** Back-compat alias for existing pricing surfaces. */
  name: string;
  free: string | boolean;
  pro: string | boolean;
  max: string | boolean;
  /**
   * ULTRA is the managed / done-for-you tier (apply-gated). Its enforcement
   * caps (PLAN_LIMITS.ultra) are deliberately NOT marketed as numbers — the
   * pricing card says "By application" — so numeric rows show "Custom" here
   * rather than a hard figure that would promise a specific cap.
   */
  ultra: string | boolean;
}

export interface PlanLimit {
  campaigns: number;
  postsPerDay: number;
  refreshesPerDay: number;
  warmupsPerDay: number;
}

export const PLAN_LIMITS = {
  free: {
    campaigns: 1,
    postsPerDay: 3,
    // Daily view-refresh is a PAID feature: both refresh entry points
    // (app/api/dashboard/route.ts and app/api/campaigns/[id]/refresh-views)
    // hardcode a cap of 0 for FREE so the button grays out and the POST 429s.
    // This marketed number MUST mirror that enforced 0 — the pricing table
    // renders "Daily view refreshes" as ✗ for free (see PLAN_FEATURES below).
    refreshesPerDay: 0,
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
    postsPerDay: 40,
    refreshesPerDay: 5,
    warmupsPerDay: 25,
  },
  // ULTRA is the managed / done-for-you tier (admin-approved, apply-gated). It's
  // NOT marketed with numbers — the pricing card shows "By application" — so
  // these are ENFORCEMENT-only, generous caps. warmupsPerDay is 0 because the
  // automated warmup bot is disabled for Ultra (a human VA warms manually);
  // Phase-3 gating enforces the real disable. Displayed nowhere, so no pricing
  // drift.
  ultra: {
    campaigns: 25,
    postsPerDay: 100,
    refreshesPerDay: 25,
    warmupsPerDay: 0,
  },
} as const satisfies Record<"free" | "pro" | "max" | "ultra", PlanLimit>;

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    name: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    free: true,
    pro: true,
    max: true,
    ultra: true,
  },
  {
    // ULTRA is managed / done-for-you (apply-gated) — numeric caps show
    // "Custom" so the table never promises a hard figure (see PlanFeature).
    feature: "Campaigns",
    name: "Campaigns",
    free: `${PLAN_LIMITS.free.campaigns} campaign`,
    pro: `${PLAN_LIMITS.pro.campaigns} campaigns`,
    max: `${PLAN_LIMITS.max.campaigns} campaigns`,
    ultra: "Custom",
  },
  {
    feature: "Posts per day",
    name: "Posts per day",
    free: `${PLAN_LIMITS.free.postsPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.postsPerDay} / day`,
    max: `${PLAN_LIMITS.max.postsPerDay} / day`,
    ultra: "Custom",
  },
  {
    // Refresh is a paid feature — free is enforced at 0 (see PLAN_LIMITS.free
    // above), so it renders as ✗ rather than a misleading "0 / day".
    feature: "Daily view refreshes",
    name: "Daily view refreshes",
    free: false,
    pro: `${PLAN_LIMITS.pro.refreshesPerDay} / day`,
    max: `${PLAN_LIMITS.max.refreshesPerDay} / day`,
    ultra: "Custom",
  },
  {
    // Warm-up is exclusively part of the managed Ultra tier (owner directive
    // 2026-07-01) — no self-serve plan includes it, so only Ultra is ✓.
    feature: "Auto warm-up (Ultra only)",
    name: "Auto warm-up (Ultra only)",
    free: false,
    pro: false,
    max: false,
    ultra: true,
  },
  {
    feature: "Google Drive batch auto-import",
    name: "Google Drive batch auto-import",
    free: false,
    pro: true,
    max: true,
    ultra: true,
  },
  {
    feature: "Video inspiration scraper",
    name: "Video inspiration scraper",
    free: false,
    pro: true,
    max: true,
    ultra: true,
  },
  {
    feature: "Research agent",
    name: "Research agent",
    free: false,
    pro: false,
    max: true,
    ultra: true,
  },
  {
    feature: "AI Video Feedback (brain-response scoring)",
    name: "AI Video Feedback (brain-response scoring)",
    free: false,
    pro: false,
    max: true,
    ultra: true,
  },
  {
    // Discord/Slack auto-feedback is a managed Max+ capability — not on
    // self-serve Pro (landing/pricing surfaces hide it for Pro).
    feature: "Auto-feedback via Discord & Slack",
    name: "Auto-feedback via Discord & Slack",
    free: false,
    pro: false,
    max: true,
    ultra: true,
  },
  {
    // Portfolio Maker is a standalone $50 one-time product for Free/Pro, but
    // it's included free for Max, Ultra (and Admin) — see
    // lib/portfolio/entitlement.ts.
    feature: "Creator portfolio website",
    name: "Creator portfolio website",
    free: "$50 one-time",
    pro: "$50 one-time",
    max: "Included free",
    ultra: "Included free",
  },
] as const;
