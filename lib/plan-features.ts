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

// Aliased to the ONE canonical union (lib/plan-tiers.ts) — this used to be a
// fourth hand-written copy of the Prisma enum. `import type` only, so nothing
// from @prisma/client reaches the client bundles that import this module.
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import type { PlanTier } from "@/lib/plan-tiers";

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
   * ═══ LITE'S CAPS ARE NOW AN OWNER DECISION (2026-08-08) ═══════════════════
   * Verbatim: *"for lite keep it at 40 posts a day on api posting for pro do 60
   * and for max do 100"*, and *"lite is only limited to api posting without
   * auto warmup or editing"*.
   *
   * `LITE_LIMITS_ARE_PROVISIONAL` (below) is therefore now **false**. What the
   * owner supplied is `postsPerDay` — read the per-field notes: two of the four
   * fields on this row are STILL not owner-set and say so.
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
   *   refreshesPerDay 0 — ⚠️ STILL NO OWNER NUMBER. Unchanged. View refresh
   *                       burns metered RapidAPI provider budget
   *                       (lib/scrape/*-budget.ts) and those guards FAIL OPEN,
   *                       so a brand-new tier starts at 0. Most likely of the
   *                       four to be wrong: the codebase repeatedly calls
   *                       refresh "a paid feature" and LITE is a paid tier.
   *   warmupsPerDay   0 — CONFIRMED by the same quote: LITE is "without auto
   *                       warmup". This is the OLD in-app warmup counter; the
   *                       PARTNER's warmup rides on `PREMIUM_POST` credits,
   *                       which LITE also cannot reach (it has none).
   */
  lite: {
    campaigns: Infinity,
    postsPerDay: 40,
    refreshesPerDay: 0,
    warmupsPerDay: 0,
  },
  /**
   * `postsPerDay` 60 — OWNER, 2026-08-08: *"for pro do 60"* (his first message
   * said 70; he corrected it in the same conversation, and also confirmed
   * *"70/100 is per day"*, i.e. these are DAILY caps, not monthly). An INCREASE
   * from 10.
   *
   * ⚠️ THIS COUNTS API POSTS ONLY, AND IT IS NOT A CREDIT BUDGET. PRO's 90
   * monthly credits (lib/credits/plans.ts) buy PREMIUM posts, edits and extra
   * boosted campaigns; they place no bound at all on API posting. The two must not
   * be reconciled with each other — that arithmetic ("100 credits ≈ 3.3
   * posts/day, so LITE must stay near that") is what held the LITE row at 3,
   * and it was reasoning about the wrong rail.
   *
   * `campaigns` is `Infinity` — see the LITE row: normal campaigns cost Ripple
   * nothing, so every sold tier gets unlimited ones. `refreshesPerDay` and
   * `warmupsPerDay` are UNCHANGED; the owner gave posts/day and campaigns.
   */
  pro: {
    campaigns: Infinity,
    postsPerDay: 60,
    refreshesPerDay: 3,
    warmupsPerDay: 10,
  },
  /**
   * `postsPerDay` 100 — OWNER, 2026-08-08: *"for max do 100"*, *"70/100 is per
   * day"*. An INCREASE from 40. Same note as PRO: this is the API rail, and
   * MAX's 190 monthly credits are a separate budget for the PREMIUM rail.
   */
  max: {
    campaigns: Infinity,
    postsPerDay: 100,
    refreshesPerDay: 5,
    warmupsPerDay: 25,
  },
} as const satisfies Record<"free" | "lite" | "pro" | "max", PlanLimit>;

/**
 * ✅ RESOLVED 2026-08-08 — `false`. `PLAN_LIMITS.lite.postsPerDay` is now the
 * owner's number, not a fail-closed floor: *"for lite keep it at 40 posts a day
 * on api posting"*.
 *
 * KEPT, NOT DELETED, and kept as `false` rather than removed, for two reasons:
 * the flag is what the marketing surfaces in lib/pricing-display.ts point at
 * when they explain where LITE's bullets come from, and flipping it back to
 * `true` is the correct move if a future tier is ever introduced on a floor
 * again. Nothing branches on it; it is documentation with a type.
 *
 * ⚠️ IT SAYS THE **METERING SURFACE** IS DECIDED — NOT EVERY FIELD ON THE ROW.
 * `postsPerDay` (40) and `campaigns` (unlimited) are both the owner's, and
 * together they are the whole bound on the tier: LITE is outside the credit
 * system, so nothing else limits it. `refreshesPerDay` (0) is STILL
 * agent-chosen and still flagged individually in the per-field notes above —
 * it is a provider-cost decision, not a metering one.
 */
export const LITE_LIMITS_ARE_PROVISIONAL = false;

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
 *     credit allotment (PRO 90 / MAX 190, lib/credits/plans.ts) is the same
 *     axis. As of 2026-08-08 BOTH are owner numbers: posts/day 60 vs 100, and
 *     the allotments re-derived from the partner's and the editor's real costs.
 *     A THIRD numeric axis joined them — bundled boosted campaigns, PRO 1 vs
 *     MAX 3 (lib/plan/boosted-campaigns.ts) — which is where campaign volume
 *     went when the free kind became unlimited.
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

/**
 * Render the campaigns cell. `Infinity` is a real, deliberate value in
 * `PLAN_LIMITS` (normal campaigns cost Ripple nothing), and `${Infinity}` in a
 * template literal prints the word "Infinity" — so the formatting lives in one
 * function rather than being a bug waiting at three call sites.
 */
function campaignsCell(count: number): string {
  if (count === Infinity) return "Unlimited";
  return count === 1 ? "1 campaign" : `${count} campaigns`;
}

/**
 * "1 included, then 50 credits/mo each" — both halves DERIVED, never re-typed.
 * The inclusion is the owner's bundling decision (and real money: $25/month of
 * partner cost per bundled campaign) and the price is the rate table.
 *
 * Returns `false` — the table's "not available" value — for a tier that includes
 * none, because on those tiers it is not "0 included" but genuinely unreachable:
 * LITE/FREE/ADMIN have no premium rail at all
 * (`boostedCampaignEntitlement` returns 0 for them however many add-ons they
 * hold), so a cell reading "0 included, then 50 credits/mo each" would advertise
 * a purchase that cannot be made.
 */
function boostedCampaignsCell(tier: PlanTier): string | boolean {
  const included = INCLUDED_BOOSTED_CAMPAIGNS[tier];
  if (included === 0) return false;
  return `${included} included, then ${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits/mo each`;
}

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    name: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // ⬅️ 2026-08-08: no longer a per-tier NUMBER. A normal campaign is API
    // posting only and costs Ripple $0, so all three tiers are `Infinity` in
    // PLAN_LIMITS and rendering `${Infinity} campaigns` would literally print
    // "Infinity campaigns". Still DERIVED from the table rather than a flat
    // string, so re-capping a tier shows up here automatically.
    feature: "Campaigns",
    name: "Campaigns",
    lite: campaignsCell(PLAN_LIMITS.lite.campaigns),
    pro: campaignsCell(PLAN_LIMITS.pro.campaigns),
    max: campaignsCell(PLAN_LIMITS.max.campaigns),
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
