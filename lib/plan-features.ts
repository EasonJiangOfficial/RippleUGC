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
 * i.e. Lite 40 posts/day, Pro 60, Max 100, and UNLIMITED normal campaigns on
 * every sold tier (all owner numbers, 2026-08-08). We deliver exactly what we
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

export type Plan = "FREE" | "PRO" | "MAX" | "ADMIN";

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

/**
 * ⚠️ `warmupsPerDay` WAS THE FOURTH FIELD HERE AND IS GONE (2026-08-08).
 *
 * TOMBSTONE. It was the daily cap on the IN-APP WARMUP product — the headless
 * browser bot that liked / followed / scrolled around each publish. Its only
 * reader was `canCreateWarmupSession` (lib/plan.ts), whose only caller was
 * `POST /api/accounts/[id]/auto-warmup`; the bot ENGINE went 2026-07-12 and the
 * route, the counter, the `warmup-session` queue, the `EngagementSession`
 * rows behind it and the `WARMUP_FEATURE_ENABLED` flag all went with the
 * product on 2026-08-08 (see the tombstones in lib/plan.ts,
 * lib/feature-flags.ts and lib/posts/warmup-gate.ts). The field then sat here
 * with ZERO consumers, kept only because a concurrent lane owned this file.
 *
 * "Warmup" now means the PARTNER'S PHONE FARM, which is billed per post on the
 * premium credit rail (`PREMIUM_POST`, lib/credits/rates.ts) and bundled per
 * BOOSTED CAMPAIGN (lib/plan/boosted-campaigns.ts). Neither is a per-day
 * counter, so do NOT re-add a `warmupsPerDay` to represent it — it would be a
 * limit nothing enforces, advertised beside three that are.
 */
export interface PlanLimit {
  campaigns: number;
  postsPerDay: number;
  refreshesPerDay: number;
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
  },
  /**
   * ═══ LITE'S CAPS ARE NOW AN OWNER DECISION (2026-08-08) ═══════════════════
   * Verbatim: *"for lite keep it at 40 posts a day on api posting for pro do 60
   * and for max do 100"*, and *"lite is only limited to api posting without
   * auto warmup or editing"*.
   *
   * `LITE_LIMITS_ARE_PROVISIONAL` (below) is therefore now **false**. What the
   * owner supplied is `postsPerDay` — read the per-field notes: one of the
   * three fields on this row is STILL not owner-set and says so.
   *
   * ⚠️ LITE'S `postsPerDay` IS THE ENTIRE METERING SURFACE FOR THE TIER, and
   * that is now a deliberate design rather than an accident. LITE holds ZERO
   * credits and is outside the credit system (lib/credits/plans.ts), and the
   * API posting rail costs no credits on ANY plan (lib/credits/rates.ts v2), so
   * this daily cap is the only bound that exists on what a LITE customer
   * consumes. 40/day at $49/mo is the owner's call, and it is cheap to serve:
   * the API rail is Post-for-Me, not the partner's phone farm.
   *
   * Per-field reasoning:
   *   campaigns Infinity — OWNER, 2026-08-08. A NORMAL campaign is API posting
   *                       only and costs Ripple $0, so there is nothing to
   *                       ration; the cost that DOES exist is a BOOSTED
   *                       campaign ($25/month), which is a separate axis
   *                       entirely — a $49/month add-on LITE cannot buy at all
   *                       (lib/plan/boosted-campaigns.ts). An INCREASE from 1.
   *   postsPerDay    40 — OWNER, 2026-08-08. An INCREASE from the 3 that stood
   *                       here as a fail-closed floor, so no existing user
   *                       loses capacity. Production's heaviest single day
   *                       across 90 days and 44 paying users was 39 posts.
   *   refreshesPerDay 1 — ⬅️ WAS 0, RAISED 2026-08-15. Still not a number the
   *                       owner typed; what he DID rule is the category —
   *                       *"give LITE everything except boosted"*, and
   *                       separately that credit-metered things stay PRO+. View
   *                       refresh is neither boosted nor credit-metered, so a
   *                       hard 0 was the one remaining place LITE was denied a
   *                       plain software feature. The old note here predicted
   *                       exactly this ("the most likely of the three to be
   *                       wrong: the codebase repeatedly calls refresh 'a paid
   *                       feature' and LITE is a paid tier"), and it was right.
   *
   *                       WHY 1 AND NOT 3. Refresh is the ONE unlocked feature
   *                       with a real per-use provider cost: it burns metered
   *                       RapidAPI budget (lib/scrape/*-budget.ts) and those
   *                       guards FAIL OPEN, so the entry tier gets the smallest
   *                       non-zero step rather than parity. 1 / 3 / 5 also keeps
   *                       the ladder intact — this row must not equal PRO's, or
   *                       a numeric row that was a genuine reason to upgrade
   *                       stops being one. Raising it later is cheap; it is a
   *                       single number with one enforcement point per entry.
   *
   *                       ⚠️ ENFORCED FROM THIS CONSTANT, NOT FROM SiteSettings.
   *                       PRO/MAX read `maxProRefreshes`/`maxMaxRefreshes` off
   *                       the settings row so an operator can tune them live.
   *                       There is no `maxLiteRefreshes` column and adding one
   *                       is a schema change this unit was not authorised to
   *                       make, so the three refresh entry points read
   *                       `PLAN_LIMITS.LITE.refreshesPerDay` directly. If LITE's
   *                       cap ever needs to be operator-tunable, that is the
   *                       migration to write — until then this constant IS the
   *                       enforced number, which is why it may not drift.
   *
   * (A fourth field, `warmupsPerDay: 0`, stood here and was CONFIRMED by the
   * same quote — LITE is "without auto warmup". It went with the field itself
   * on 2026-08-08; see the tombstone on {@link PlanLimit}. The owner's "without
   * auto warmup" is still true of LITE and is still ENFORCED, just not by a
   * counter: the partner's warmup rides on `PREMIUM_POST` credits and bundled
   * boosted campaigns, and LITE can reach neither — it is outside the credit
   * system (lib/credits/plans.ts) and off the premium rail
   * (lib/plan/publish-routing.ts).)
   */
  lite: {
    campaigns: Infinity,
    postsPerDay: 40,
    refreshesPerDay: 1,
  },
} as const satisfies Record<"free" | "pro" | "max", PlanLimit>;

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    name: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    lite: true,
    pro: true,
    max: true,
  },
  {
    feature: "UGC Deals",
    name: "UGC Deals",
    free: `${PLAN_LIMITS.free.campaigns} UGC deal`,
    pro: `${PLAN_LIMITS.pro.campaigns} UGC deals`,
    max: `${PLAN_LIMITS.max.campaigns} UGC deals`,
  },
  {
    // The one campaign axis that DOES cost money — the partner's phone farm
    // warms the accounts up and posts by hand, at $25/month of real cost to
    // Ripple. PRO bundles 1 and MAX bundles 3 (owner, 2026-08-08); extras are
    // 50 credits/month each. LITE is `false` — not "0 included" but genuinely
    // unavailable, because LITE has no premium rail at all
    // (lib/plan/publish-routing.ts) and no credits to buy one with.
    //
    // BOTH numbers are DERIVED — the inclusion from
    // INCLUDED_BOOSTED_CAMPAIGNS, the price from the rate table — so this row
    // cannot drift from the margin arithmetic in lib/credits/plans.ts, which
    // subtracts the bundled campaigns before the credits.
    feature: "Boosted campaigns (warmed up & posted for you)",
    name: "Boosted campaigns (warmed up & posted for you)",
    lite: false,
    pro: boostedCampaignsCell("PRO"),
    max: boostedCampaignsCell("MAX"),
  },
  {
    // ⬅️ RENAMED 2026-08-08. It read "Posts per day", which is the one thing it
    // is NOT: it counts the API rail only. A buyer comparing this row against
    // the credits row below has to be told which rail each one governs, or the
    // obvious (wrong) reading is "credits are my posting budget" — and on that
    // reading MAX's 190 credits look like the whole difference between the
    // tiers, which is precisely the arithmetic that made MAX look unbuyable.
    //
    // ⚠️ THIS ROW IS MAX'S LARGEST NON-PURCHASABLE ADVANTAGE, AND IT IS THE ONE
    // NOBODY WAS TOLD ABOUT. There is no credit price for an API post (the
    // `POST` action was REMOVED in rate-table v2, not zeroed), so PRO's 60/day
    // cannot be raised by any top-up at any price. MAX's +40/day is +1,200
    // posts a month that money cannot buy on PRO. See
    // `MAX_ONLY_BENEFITS["api-post-headroom"]` (lib/plan/max-benefits.ts).
    feature: "API auto-posting: no credits, ever",
    name: "API auto-posting: no credits, ever",
    lite: `${PLAN_LIMITS.lite.postsPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.postsPerDay} / day`,
    max: `${PLAN_LIMITS.max.postsPerDay} / day`,
  },
  {
    // The OTHER rail, and the row that was missing entirely. PRO 90 / MAX 190
    // (owner, 2026-08-08) is the single biggest per-month difference between
    // the two paid tiers and no pricing surface stated it — the comparison
    // table, the landing cards and the decide page all omitted credits
    // completely, which left MAX's price rise looking unexplained.
    //
    // LITE is `false` rather than "0": it is outside the credit system, not on
    // an empty balance. See `creditsCell`.
    //
    // ⬅️ UPDATED 2026-08-12: `PREMIUM_POST_CREDITS` is now a PER-PLATFORM unit
    // price (0.5, was a flat 2), so "${PREMIUM_POST_CREDITS} per premium post"
    // would understate a multi-platform post's real cost. The line names the
    // unit explicitly instead of implying a whole-post total.
    feature: `Credits for premium posting & editing (${PREMIUM_POST_CREDITS} per platform posted)`,
    name: `Credits for premium posting & editing (${PREMIUM_POST_CREDITS} per platform posted)`,
    lite: creditsCell("LITE"),
    pro: creditsCell("PRO"),
    max: creditsCell("MAX"),
  },
  {
    // ⬅️ LITE 0 → 1 / day (2026-08-15). Refresh is a paid feature and LITE is a
    // paid tier; the ✗ was the last place a plain software feature was denied
    // to it. It is DELIBERATELY not PRO's number — refresh is the one unlocked
    // feature with a real per-use provider cost, so the ladder stays 1/3/5. See
    // the per-field note on PLAN_LIMITS.lite for why, and for the fact that
    // LITE's cap is enforced from this constant rather than from SiteSettings.
    feature: "Daily view refreshes",
    name: "Daily view refreshes",
    lite: `${PLAN_LIMITS.lite.refreshesPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.refreshesPerDay} / day`,
    max: `${PLAN_LIMITS.max.refreshesPerDay} / day`,
  },
  {
    // ⬅️ LITE unlocked 2026-08-15. Gates moved in the same commit:
    // /api/videos/from-drive-batch, /from-drive-folder, /api/drive/folders,
    // /api/oauth/google-drive(+callback) and POST|PATCH
    // /api/campaigns/[id]/drive-watch all now call `requireSoftwareFeatureUser`,
    // and the worker's per-tick owner re-check (lib/drive/plan-gate.ts) moved to
    // `isSoftwareFeaturePlan` so a LITE folder is not paused the tick after it
    // is created.
    feature: "Google Drive batch auto-import",
    name: "Google Drive batch auto-import",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // ⬅️ LITE unlocked 2026-08-15 — the owner named this one first ("make sure
    // the lite plan has the inspiration library"). Every /api/inspiration/*
    // route and every /api/campaigns/[id]/inspiration/* route now calls
    // `requireSoftwareFeatureUser`.
    feature: "Video inspiration scraper",
    name: "Video inspiration scraper",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08 (owner: Pro and Max get the same features);
    // LITE on 2026-08-15. The gate is app/api/inspiration/ask(/[id])/route.ts →
    // `requireSoftwareFeatureUser`, and its client twin is
    // components/inspiration/InspirationCreatorsPage.tsx, which reads
    // `softwareFeaturesAvailable`.
    feature: "Research agent",
    name: "Research agent",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08, LITE on 2026-08-15. Gate: lib/sapient/access.ts
    // → `isSoftwareFeatureEligible`. Asked directly whether "all the features"
    // covered the AI ones that cost real money per use, the owner said yes; the
    // COGS bound is the per-USER monthly scan cap in that module, which did not
    // move, so widening admission raises nobody's ceiling.
    // (The creator-facing PAGE is separately disabled right now —
    // app/video-feedback/page.tsx redirects — but the API gate is live and the
    // marketed claim must match the gate, not the temporary UI closure.)
    feature: "AI Video Feedback (brain-response scoring)",
    name: "AI Video Feedback (brain-response scoring)",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08, LITE on 2026-08-15. TWO gates move together
    // and both now admit LITE: the setup route
    // (app/api/brand/messaging/[platform]/feedback-channel) and the sessionless
    // send path (lib/messaging/feedback.ts). Moving only one produces a channel
    // a brand can switch on and never receive a message from.
    //
    // ⚠️ NOT ON THE OWNER'S EXPLICIT LIST, AND UNLOCKED ANYWAY — flagged here
    // rather than done quietly. It is pure software (a webhook post), costs no
    // credits on any tier and involves no human, so "everything except boosted"
    // covers it. If the owner meant to keep it PRO+, this row and those two
    // gates are the revert.
    feature: "Auto-feedback via Discord & Slack",
    name: "Auto-feedback via Discord & Slack",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // Portfolio Maker is included free on EVERY plan since 2026-08-08 — see
    // lib/portfolio/entitlement.ts. There is no paid tier of it left.
    feature: "Creator portfolio website",
    name: "Creator portfolio website",
    free: "Included free",
    pro: "Included free",
    max: "Included free",
  },
] as const;
