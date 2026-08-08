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
 * i.e. Lite 3 posts/1 campaign, Pro 10/3, Max 40/10. We deliver exactly what we
 * promise — never silently over- or under-deliver vs. the pricing page.
 *
 * ⚠️ THE SOLD TIERS ARE LITE / PRO / MAX (owner, 2026-07-31). FREE keeps a row
 * in `PLAN_LIMITS` because it is a real INTERNAL state — spec Q17: a "computed
 * terminal state (lapsed trial / coaching / Stripe lapse), NOT a purchasable
 * tier" — and `canCreatePost`/`canCreateCampaign` must still resolve limits for
 * it. It is deliberately absent from `PLAN_FEATURES` and from every record in
 * lib/pricing-display.ts, which are the MARKETED surfaces. Do not re-add it
 * there; `SoldTier` exists to make that a compile error.
 */

// Aliased to the ONE canonical union (lib/plan-tiers.ts) — this used to be a
// fourth hand-written copy of the Prisma enum. `import type` only, so nothing
// from @prisma/client reaches the client bundles that import this module.
export type { PlanTier } from "@/lib/plan-tiers";
export type Plan = import("@/lib/plan-tiers").PlanTier;

/**
 * One row of the MARKETED comparison table.
 *
 * The `free` column was REMOVED on 2026-07-31 and replaced by `lite`. FREE is
 * no longer sold (see the module header), so a Free column advertised a tier
 * nobody can buy; LITE is the entry tier that took its slot on the pricing
 * surfaces. Every key here is a {@link import("./pricing-display").SoldTier}.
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
   * ⚠️ 2026-07-31 — THE STAKES WENT UP AND THE NUMBERS DID NOT CHANGE. LITE now
   * has an owner-set PRICE ($49/mo, $490/yr — lib/pricing-display.ts) and is on
   * sale as the entry tier. The owner gave PRICES only; they still have not
   * given LITE's caps, and spec Q8 says only that LITE "keeps posting via
   * Post-for-Me under the EXISTING plan limits" — i.e. it points at this table
   * rather than supplying values. So these remain the fail-closed floor, now
   * attached to a paying customer. Concretely: LITE's marketed feature list is
   * identical to what FREE used to offer, for $49/mo. That is a PRODUCT
   * question, not a code question, and it is escalated rather than papered
   * over — do not "fix" it by raising these numbers without an owner number.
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
} as const satisfies Record<"free" | "lite" | "pro" | "max", PlanLimit>;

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
 * LITE REPLACED FREE in `PLAN_FEATURES` below (2026-07-31).
 *
 * `PLAN_FEATURES` is the MARKETED comparison table rendered on the landing
 * pricing cards, the post-trial decide page, and the in-app pricing page. It
 * shows exactly the tiers on sale, so the columns are now LITE / PRO / MAX.
 *
 * ⚠️ EVERY `lite:` VALUE BELOW IS `false` OR THE FLOOR, AND THAT IS DELIBERATE.
 * Spec Q8 keeps LITE on the old Post-for-Me quota path and OUTSIDE the credit
 * system; `PRO_TIER_PLANS` (lib/plan-entitlement.ts) does NOT contain LITE, so
 * `requireProUser()` denies it Drive batch import, the inspiration scraper and
 * every other Pro-gated route. Marking any of these `true` for LITE would
 * advertise a feature the server refuses. If LITE is meant to have them, the
 * fix is to add LITE to `PRO_TIER_PLANS` — an entitlement decision — and only
 * then flip the column.
 *
 * ⚠️ PRO vs MAX: spec Q17 says the two are "differentiated by credit volume
 * only, not by feature access". As of 2026-08 that is TRUE of the FEATURE rows
 * below — the owner directed it explicitly ("make sure the pro and max plans
 * have access to the same things now — insp section, auto editing, auto
 * posting, all the features"), on the finding that every current PRO and MAX
 * subscriber is on the SAME legacy $49/mo plan. The research agent, AI Video
 * Feedback and Discord/Slack auto-feedback gates were widened to PRO-or-above
 * in the same commit that flipped their `pro:` columns here.
 *
 * ONE ROW IS STILL NOT FLAT, AND IT IS DELIBERATE:
 *   · The NUMERIC rows (campaigns, posts/day, view refreshes) still differ.
 *     Those are QUOTA, not feature access, and they mirror `PLAN_LIMITS` which
 *     the enforcement side still applies. "Same features" ≠ "same quota" — the
 *     credit allotment (PRO 100 / MAX 500, lib/credits/plans.ts) is the same
 *     axis and is likewise untouched. Both await an owner number.
 *
 * "Creator portfolio website" WAS the second one — a "$50 one-time" string for
 * Lite/Pro against "Included free" for Max, held open as spec Q17 item 3. The
 * owner closed it on 2026-08-08: "For the free portfolio just include that in
 * the plans. It shouldn't cost anything. Remove the $50 or payment thing." It
 * is now a flat boolean `true` on every tier, and the $50 charge behind it has
 * been removed from the tree entirely (lib/portfolio/entitlement.ts).
 *
 * A row here must never claim MORE than the gate allows, and must never claim
 * LESS either — a PRO customer reading `false` beside a feature their plan now
 * unlocks is a page that lies in the other direction.
 */

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    name: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    lite: true,
    pro: true,
    max: true,
  },
  {
    feature: "Campaigns",
    name: "Campaigns",
    lite: `${PLAN_LIMITS.lite.campaigns} campaign`,
    pro: `${PLAN_LIMITS.pro.campaigns} campaigns`,
    max: `${PLAN_LIMITS.max.campaigns} campaigns`,
  },
  {
    feature: "Posts per day",
    name: "Posts per day",
    lite: `${PLAN_LIMITS.lite.postsPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.postsPerDay} / day`,
    max: `${PLAN_LIMITS.max.postsPerDay} / day`,
  },
  {
    // Refresh is a paid feature — lite is enforced at 0 (see PLAN_LIMITS.lite
    // above), so it renders as ✗ rather than a misleading "0 / day".
    feature: "Daily view refreshes",
    name: "Daily view refreshes",
    lite: false,
    pro: `${PLAN_LIMITS.pro.refreshesPerDay} / day`,
    max: `${PLAN_LIMITS.max.refreshesPerDay} / day`,
  },
  {
    feature: "Google Drive batch auto-import",
    name: "Google Drive batch auto-import",
    lite: false,
    pro: true,
    max: true,
  },
  {
    feature: "Video inspiration scraper",
    name: "Video inspiration scraper",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08 (owner: Pro and Max get the same features).
    // The gate is app/api/inspiration/ask(/[id])/route.ts → `requireProUser`,
    // and its client twin is components/inspiration/InspirationCreatorsPage.tsx.
    feature: "Research agent",
    name: "Research agent",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08. Gate: lib/sapient/access.ts → `isProTierPlan`.
    // (The creator-facing PAGE is separately disabled right now —
    // app/video-feedback/page.tsx redirects — but the API gate is live and the
    // marketed claim must match the gate, not the temporary UI closure.)
    feature: "AI Video Feedback (brain-response scoring)",
    name: "AI Video Feedback (brain-response scoring)",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08. TWO gates move together and both are PRO+:
    // the setup route (app/api/brand/messaging/[platform]/feedback-channel)
    // and the sessionless send path (lib/messaging/feedback.ts).
    feature: "Auto-feedback via Discord & Slack",
    name: "Auto-feedback via Discord & Slack",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // Included free on EVERY plan since 2026-08-08 — the one-time charge is
    // gone, not merely waived. See lib/portfolio/entitlement.ts (spec Q17 §3,
    // resolved). A price string here would re-advertise a charge that no code
    // path can take.
    feature: "Creator portfolio website",
    name: "Creator portfolio website",
    lite: true,
    pro: true,
    max: true,
  },
] as const;
