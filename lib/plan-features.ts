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

// Aliased to the ONE canonical union (lib/plan-tiers.ts) — this used to be a
// fourth hand-written copy of the Prisma enum. `import type` only, so nothing
// from @prisma/client reaches the client bundles that import this module.
export type { PlanTier } from "@/lib/plan-tiers";
export type Plan = import("@/lib/plan-tiers").PlanTier;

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
  /**
   * ⚠️⚠️ THE NUMBERS BELOW ARE PROVISIONAL AND NEED AN OWNER DECISION. ⚠️⚠️
   * See {@link LITE_LIMITS_ARE_PROVISIONAL} directly below this table.
   *
   * LITE is Ripple V2's entry tier (spec Q5: "LITE / PRO / MAX"). The owner
   * specified LITE's CREDIT allotment — 0, and more importantly that LITE is
   * not credit-metered at all (Q7/Q8) — but never specified LITE's Post-for-Me
   * DAILY QUOTA, which is what this table actually controls via `canCreatePost`.
   * Since LITE is outside the credit system, THIS TABLE IS THE ENTIRE METERING
   * SURFACE FOR THE TIER. Getting it wrong is not cosmetic.
   *
   * WHY THESE PARTICULAR VALUES — they are the FLOOR, chosen because the floor
   * is the only value that is correct under BOTH open readings of what LITE is:
   *   · if LITE REPLACES FREE as the entry tier, FREE's caps are the
   *     continuity-preserving answer for the 12 existing FREE users; and
   *   · if LITE sits ABOVE FREE as a cheap paid tier, the floor merely
   *     under-provisions — which is visible, users complain, and it is a
   *     one-line fix. The opposite error (handing LITE something near PRO's
   *     capacity for less money) is an invisible revenue leak nobody reports.
   * Fail closed. Do not raise these without an owner number.
   *
   * NOTE: this is deliberately its OWN object and not `lite: PLAN_LIMITS.free`.
   * The placeholder it replaces was an alias, which meant any future change to
   * FREE silently moved LITE too. A test pins the non-identity.
   *
   * Per-field reasoning:
   *   campaigns       1 — no owner number. One campaign is the entry-tier shape.
   *   postsPerDay     3 — no owner number. Note V2 PRO gets 100 credits ≈ 100
   *                       posts/MONTH ≈ 3.3/day, so anything much above 3/day
   *                       would make the UNMETERED tier out-post the metered one.
   *                       That arithmetic is the strongest argument these numbers
   *                       are in the right neighbourhood — but it is an inference.
   *   refreshesPerDay 0 — view refresh burns metered RapidAPI provider budget
   *                       (lib/scrape/*-budget.ts), and those budget guards FAIL
   *                       OPEN. Granting a brand-new tier refreshes is an
   *                       unbudgeted provider-cost increase, so it starts at 0.
   *                       ⚠️ MOST LIKELY OF THE FOUR TO BE WRONG: the codebase
   *                       repeatedly calls refresh "a paid feature", and LITE is
   *                       a paid tier, so a LITE user seeing a greyed-out refresh
   *                       button may read as broken. Owner decision.
   *   warmupsPerDay   0 — warmup is marketed as "available on Pro and Max"
   *                       (the literal refusal copy in lib/plan.ts). Granting it
   *                       to LITE would contradict live user-facing copy.
   */
  lite: {
    campaigns: 1,
    postsPerDay: 3,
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
} as const satisfies Record<"free" | "lite" | "pro" | "max" | "ultra", PlanLimit>;

/**
 * A machine-readable marker that `PLAN_LIMITS.lite` is NOT an owner-approved
 * product, only a fail-closed floor. Read the big comment on the `lite` row.
 *
 * Exported rather than left as a comment so the fact is greppable and a test
 * can assert it — the failure mode being guarded against is a later reader
 * seeing four plausible numbers in a table and assuming somebody chose them.
 *
 * SET THIS TO `false` in the same commit that lands the owner's real numbers.
 * Nothing branches on it; it is documentation with a type.
 */
export const LITE_LIMITS_ARE_PROVISIONAL = true;

/**
 * LITE is deliberately ABSENT from `PLAN_FEATURES` below.
 *
 * `PLAN_FEATURES` is the MARKETED comparison table rendered on the landing
 * pricing cards, the post-trial decide page, and the competitor table. Adding a
 * LITE column would publish a tier whose price does not exist (there is no LITE
 * Stripe price id in lib/stripe.ts) and whose limits are the provisional floor
 * above. The tier ships to the pricing surfaces when the owner sets its price
 * and caps — not before. `lib/pricing-display.ts` likewise enumerates only
 * free/pro/max, so no pricing surface changes as a result of this unit.
 */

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
