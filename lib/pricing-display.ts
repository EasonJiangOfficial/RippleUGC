/**
 * Centralized DISPLAY pricing for the pricing + trial-decision surfaces.
 *
 * IMPORTANT: these are display-only numbers. The actual charge comes from
 * Stripe via the price IDs mapped in lib/stripe.ts — the checkout route
 * sends { tier, interval } and Stripe bills the real amount. Keep these in
 * sync with the Stripe dashboard prices.
 *
 * ═══ CURRENT DECISION — owner, 2026-07-31 (Ripple V2 tier restructure) ══════
 * The tiers SOLD are LITE / PRO / MAX. There is no $0 tier on sale.
 *
 *   | Tier | Monthly | Yearly per-month | Billed yearly |
 *   | LITE | $49     | $40.83           | $490          |
 *   | PRO  | $149    | $124.17          | $1,490        |
 *   | MAX  | $349    | $290.83          | $3,490        |
 *
 * ⚠️ PRO MOVED ON 2026-08-08 ($129 → $149); MAX is UNCHANGED at $349. Owner,
 * verbatim: *"im willing to increase price to 149 and 349"*. It is one half of
 * the pricing-ladder change — the other half is the credit allotments, which
 * were re-derived from the partner's and the editor's real costs
 * (lib/credits/plans.ts), and the NORMAL/BOOSTED campaign split
 * (lib/plan/boosted-campaigns.ts). Read those before reading a price rise as a
 * margin grab: at $129 with 1 bundled $25/month boosted campaign, PRO's
 * worst-case floor was under 20%. $149 puts it at 30%.
 * ⚠️ NOBODY IS RE-BILLED. Existing subscribers keep renewing on their old
 * Stripe prices, which `STRIPE_PRICE_LEGACY_PRO` / `_MAX` keep mapping to the
 * right tier (lib/stripe.ts). These figures are DISPLAY ONLY; the owner has to
 * create the new Stripe prices before anything can be sold at them.
 *
 * FREE is NOT on this list and must never be added to it. It survives only as
 * an INTERNAL, COMPUTED terminal state ("no active subscription" → no access)
 * that `effectivePlan` returns for a lapsed trial, a Stripe lapse, or a
 * provisioned coaching account. Spec Q17 states it verbatim: FREE is "NOT a
 * purchasable tier". {@link SOLD_TIERS} is the enumeration every display
 * surface must iterate; a test asserts "free" never appears in it.
 *
 * ═══ THE ANNUAL DISCOUNT IS A RULE, NOT THREE LITERALS ══════════════════════
 * Annual = **2 months free**: you pay for {@link ANNUAL_MONTHS_CHARGED} months
 * and get {@link MONTHS_PER_YEAR}. Every yearly figure is DERIVED from the
 * monthly list price by {@link annualise}, so the discount is identical on all
 * three tiers by construction.
 *
 * This replaces the 2026-07-02 scheme, where the three yearly prices were
 * hand-written literals ($69→$49/mo, $99→$79/mo) and had silently drifted to
 * DIFFERENT discounts per tier — Pro was ~29% off, Max only ~20%. Nothing
 * detected it because there was no rule to violate. Do not reintroduce a
 * hand-written `yearlyMonthly` or `yearlyTotal`; change the monthly price (or
 * the rule) and let the arithmetic follow.
 */
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import {
  computePlanCeiling,
  type PlanCeiling,
} from "@/lib/landing/earnings-flow";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";
import { MAX_ONLY_BENEFIT_LABELS } from "@/lib/plan/max-benefits";
import { PLAN_LIMITS, PLAN_RAILS_SUMMARY } from "./plan-features";

/**
 * The tiers that are actually SOLD. `free` is deliberately absent — see the
 * module header. Order is ascending, and it is the display order on every
 * pricing surface.
 */
export const SOLD_TIERS = ["lite", "pro", "max"] as const;

/** A tier a customer can buy. Never includes `free`. */
export type SoldTier = (typeof SOLD_TIERS)[number];

/** Months in a year. Named so the annual rule reads as arithmetic, not magic. */
export const MONTHS_PER_YEAR = 12;

/**
 * Months actually billed on an annual plan. `12 - 10 = 2` months free — THE
 * rule. Change this one number to change the annual discount on every tier at
 * once; that is the entire point of it being a constant.
 */
export const ANNUAL_MONTHS_CHARGED = 10;

/** Months a yearly subscriber gets for free (2). Derived, never typed twice. */
export const ANNUAL_MONTHS_FREE = MONTHS_PER_YEAR - ANNUAL_MONTHS_CHARGED;

/** The annual discount as a whole percent (17) — for "Save 17%" style copy. */
export const ANNUAL_DISCOUNT_PERCENT = Math.round(
  (ANNUAL_MONTHS_FREE / MONTHS_PER_YEAR) * 100,
);

export interface TierDisplayPrice {
  monthly: number;
  /** Effective per-month price when billed yearly. */
  yearlyMonthly: number;
  /** Total charged once per year. */
  yearlyTotal: number;
}

/**
 * Monthly list price per sold tier — the ONLY hand-entered prices in this file.
 * Everything annual is derived from these by {@link annualise}.
 */
export const MONTHLY_LIST_PRICE: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 49,
    pro: 149,
    max: 349,
  });

/**
 * Apply the 2-months-free rule to a monthly price.
 *
 * `yearlyTotal` is exact (monthly × 10). `yearlyMonthly` is that total spread
 * over 12 months and rounded to CENTS — $1,290/12 = $107.50 divides evenly,
 * $490/12 = $40.8333… does not. The rounding is display-only; Stripe charges
 * `yearlyTotal` once, so a rounded per-month figure can never mis-bill anyone.
 */
function annualise(monthly: number): TierDisplayPrice {
  const yearlyTotal = monthly * ANNUAL_MONTHS_CHARGED;
  const yearlyMonthly = Math.round((yearlyTotal / MONTHS_PER_YEAR) * 100) / 100;
  return { monthly, yearlyMonthly, yearlyTotal };
}

export const PRICING: Record<SoldTier, TierDisplayPrice> = {
  lite: annualise(MONTHLY_LIST_PRICE.lite),
  pro: annualise(MONTHLY_LIST_PRICE.pro),
  max: annualise(MONTHLY_LIST_PRICE.max),
};

/**
 * Render a price for display: `"129"` for a whole-dollar amount, `"107.50"`
 * when there are cents. Without this, `${PRICING.pro.yearlyMonthly}` renders
 * `107.5` — a one-decimal price is the classic "looks like a bug" pricing typo.
 * Callers supply their own `$`.
 */
export function formatPrice(amount: number): string {
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

/**
 * `monthlyRevenueForSubscription` MOVED to lib/pricing-revenue.ts (PR #898 N6).
 * It needs the Stripe price map (`PLANS` from lib/stripe.ts), which transitively
 * loads the Stripe SDK — keeping it here pulled that SDK into every CLIENT bundle
 * importing these display helpers. Server callers import it from
 * "@/lib/pricing-revenue"; this module stays client-safe (no ./stripe import).
 */

/**
 * Pricing surfaces frame subscriptions in UGC videos, not dollars: a UGC video
 * runs ~$25, so a plan's price is quoted as the number of videos it replaces
 * (owner directive 2026-07-02).
 *
 * ⚠️ THE WORKED EXAMPLE IN THIS DOCBLOCK WAS STALE AND IS FIXED. It read
 * *"Max = 4 UGC videos/mo"*, which was true when MAX cost $99. MAX has cost
 * $349 since 2026-08-08, i.e. `vidsForPrice(349)` = **14**, and LITE/PRO are 2
 * and 6. Nothing computed from a stale docblock, but a comment stating a
 * three-and-a-half-times-wrong number beside the constant it explains is how
 * the next reader "corrects" the constant instead.
 */
export const UGC_VIDEO_RATE = 25;

/** Whole-video equivalent of a monthly price ("$99 ≈ 4 UGC videos"). */
export function vidsForPrice(monthlyPrice: number): number {
  return Math.max(1, Math.round(monthlyPrice / UGC_VIDEO_RATE));
}


/**
 * Earning-potential estimate shown on the pricing cards + landing page.
 *
 * ═══ THE MODEL MOVED TO lib/landing/earnings-flow.ts (2026-08-10) ══════════
 * This file no longer owns an earnings model; it forwards to the ONE model
 * that also powers the landing flow, so the two surfaces cannot contradict
 * each other. The old `EARNINGS_ASSUMPTIONS` — 15 min saved a video, 54 min to
 * make one, $20 a video — is gone, replaced by the owner's own figures
 * (2026-08-10): **$25 base pay a video, and 15 / 10 / 10 / 10 minutes to edit,
 * film, post and ideate**. Read that module's header before touching a number;
 * it records which of them the owner supplied and which one this codebase had
 * to choose (the 8-hour working day that stops MAX being modelled on a
 * 22.5-hour one).
 *
 * ⚠️ THE PUBLISHED HEADLINES MOVED, AND UPWARD. $1,500 (Pro) / $5,000 (Max)
 * become **$5,250 / $5,825**, and LITE — now a card on the landing page again
 * — gets $500. The driver is the owner's filming figure: the old model costed
 * one extra video at 54 minutes, the owner says a video is 45 minutes of work
 * end to end and only 10 of them survive automation. Nothing here was tuned to
 * land on a nicer number; if these are too bold that is a decision about the
 * INPUTS, made in earnings-flow.ts, not a rounding to apply here.
 *
 * `free` is still accepted as an INPUT (it is a real internal plan a lapsed
 * trial resolves to, and admin/reporting surfaces may compute against it) —
 * but it is never DISPLAYED as a purchasable option. See {@link SOLD_TIERS}.
 */
export {
  DAYS_PER_MONTH,
  DAYS_PER_WEEK,
  WORKDAY_MINUTES,
  MODELLED_BRANDS,
  VIDEOS_PER_BRAND_PER_DAY,
  FLOW_DEFAULTS,
  PLAN_AUTOMATED_LEGS,
  formatHours,
} from "@/lib/landing/earnings-flow";

export type PlanEarnings = PlanCeiling;

/**
 * "Make up to $X/mo" for one plan. A thin alias over
 * {@link computePlanCeiling} kept because four surfaces already import this
 * name (the landing cards, /pricing, /pricing/decide and the Fable depth
 * section) and renaming them buys nothing.
 */
export function computePlanEarnings(plan: "free" | SoldTier): PlanEarnings {
  return computePlanCeiling(plan);
}

/** "$23,625" — whole-dollar USD with thousands separators, no cents. */
export function formatUSD(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

/**
 * The campaigns bullet on every pricing card.
 *
 * ⚠️ THE `Infinity` BRANCH IS NOT DEFENSIVE PADDING — IT IS THE LIVE CASE.
 * `PLAN_LIMITS[tier].campaigns` became `Infinity` on all three sold tiers on
 * 2026-08-08 (a NORMAL campaign is API posting only and costs Ripple $0, so
 * there is nothing to ration). Without this branch, `${Infinity} campaigns`
 * renders the literal string **"Infinity campaigns"** on the landing pricing
 * cards, the post-trial decide page and the in-app pricing page — which is what
 * this function did the moment the caps were lifted.
 */
function campaignLabel(count: number): string {
  if (count === Infinity) return "Unlimited campaigns";
  return count === 1 ? "1 campaign" : `${count} campaigns`;
}

/**
 * Short taglines shown under plan names on decide + landing surfaces.
 *
 * Keyed by {@link SoldTier}, so `free` is not merely omitted — it is a TYPE
 * ERROR to add. That is the mechanism that keeps the "no $0 tier on sale"
 * decision from eroding one surface at a time.
 */
export const PLAN_CARD_TAGLINES: Record<SoldTier, string> = {
  lite: "Auto-posting essentials. No credits, no inspiration tools.",
  // ⚠️ NEITHER TAGLINE MAY NAME A PRO-GATED FEATURE AS MAX'S DIFFERENTIATOR.
  // MAX's used to read "Maximum reach & the AI research agent", which PRO has
  // had since 2026-08. That constraint stands.
  //
  // ⬅️ BUT "at maximum volume" WAS THE WRONG ANSWER TO IT (fixed 2026-08-08).
  // Volume is precisely what a PRO customer can BUY: credits are fungible and
  // top-ups exist, so a tagline promising more of them describes something
  // available one tier down for less money — the owner's finding that "MAX is
  // dominated by Pro plus top-ups at every level of usage". The tagline now
  // names the axis that is NOT purchasable at any price: API posting headroom,
  // which has no credit price at all (`POST` is absent from rate-table v2).
  pro: "Every feature, plus the credits to run the phone-farm rail.",
  max: "The API-posting ceiling money can't buy on Pro — 100 a day.",
};

/**
 * Three bullet highlights per tier — derived from PLAN_LIMITS and the credit
 * allotments, never hand-written.
 *
 * ⬅️ THE PRO AND MAX CARDS WERE IDENTICAL EXCEPT FOR ONE NUMBER (fixed
 * 2026-08-08). Both read [Unlimited campaigns · N posts/day · AI research
 * agent], so the only visible reason to pay $349 instead of $149 was "60 → 100"
 * with no statement of what that number governs or that it cannot be bought.
 * That is the pricing surface telling the owner's "MAX is dominated by Pro plus
 * top-ups" story back to the customer.
 *
 * The research-agent constraint that produced the duplication is UNCHANGED and
 * still respected: it is a PRO feature, so neither card may use it as MAX's
 * differentiator. It is simply no longer the third bullet on both — PRO's third
 * bullet is now its credit allotment (a real PRO advantage over LITE, and never
 * previously stated on any card) and MAX's is the non-purchasable one.
 */
export const PLAN_CARD_HIGHLIGHTS: Record<SoldTier, readonly string[]> = {
  lite: [
    campaignLabel(PLAN_LIMITS.lite.campaigns),
    `${PLAN_LIMITS.lite.postsPerDay} posts / day`,
    "Manual upload only",
  ],
  pro: [
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.postsPerDay} API posts / day — no credits`,
    `${MONTHLY_CREDIT_ALLOTMENT.PRO} credits / month`,
  ],
  max: [
    `${PLAN_LIMITS.max.postsPerDay} API posts / day — no credits`,
    `${MONTHLY_CREDIT_ALLOTMENT.MAX} credits / month`,
    // The one bullet PRO cannot match at any price. Derived from the registry
    // so the card cannot claim a benefit that has no enforcement point.
    MAX_ONLY_BENEFIT_LABELS[0],
  ],
};

/**
 * Full included-feature lists for landing pricing cards.
 *
 * LITE's bullets are generated from `PLAN_LIMITS.lite`. Its POSTS/DAY is now an
 * owner number — 40, given 2026-08-08 — and `LITE_LIMITS_ARE_PROVISIONAL`
 * (lib/plan-features.ts) is `false` accordingly. Its CAMPAIGN cap (1) and view
 * refreshes (0) are still agent-chosen; see the per-field notes on that row.
 * Either way these bullets follow the table automatically; do not hand-write
 * them.
 *
 * LITE deliberately does NOT list view refreshes (its cap is 0) or any
 * Pro-gated feature: spec Q8 keeps LITE on the old Post-for-Me quota path and
 * OUTSIDE `PRO_TIER_PLANS`, so Drive batch import and the inspiration scraper
 * are genuinely unavailable to it. They appear in
 * {@link PLAN_LANDING_NOT_INCLUDED_LITE} instead.
 */
export const PLAN_LANDING_INCLUDED: Record<SoldTier, readonly string[]> = {
  lite: [
    `${PLAN_LIMITS.lite.postsPerDay} video uploads per day`,
    campaignLabel(PLAN_LIMITS.lite.campaigns),
    // Kept short deliberately: at the landing card's column width the longer
    // "Schedule & auto-post to …" phrasing wrapped to THREE lines, which left
    // its vertically-centred check mark floating beside the middle line and
    // made the Lite card's bullet list read as ragged next to Pro's one-liners.
    "Auto-post to Instagram, TikTok, YouTube & Facebook",
    "Manual video upload",
  ],
  // ⚠️ PRO's and MAX's FEATURE bullets are now identical, and the ONLY
  // differences between these two lists are the three derived NUMBERS
  // (2026-08 — owner: Pro and Max get the same feature access). "AI research
  // agent" was added to PRO because PRO now genuinely has it; "Google Drive
  // batch import" was added to MAX because MAX always had it and the card had
  // simply never said so. Adding a feature to one list without the other is
  // how this page starts lying again.
  //
  // "Priority support" is NOT in either list any more: it is a human-service
  // promise with no gate anywhere in this codebase, so it could not be shown
  // to be true for MAX and false for PRO. If the owner wants it back it needs
  // to be a real, stated policy first.
  pro: [
    `${PLAN_LIMITS.pro.postsPerDay} API posts per day, credit-free`,
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes per day`,
    `${MONTHLY_CREDIT_ALLOTMENT.PRO} credits a month for premium posting & editing`,
    `${INCLUDED_BOOSTED_CAMPAIGNS.PRO} boosted campaign included`,
    "Google Drive batch import",
    "Video inspiration scraper",
    "AI research agent",
  ],
  // ⬅️ MAX'S LIST IS A STRICT SUPERSET OF PRO'S (2026-08-08). Every PRO bullet
  // appears here, which is what the parity ratchet now asserts — nothing was
  // moved OFF the Pro card to make this one look better. What is new is the
  // last entry: the MAX-only, non-purchasable benefits, DERIVED from
  // lib/plan/max-benefits.ts so a bullet cannot exist without a server-side
  // enforcement point recorded beside it.
  max: [
    `${PLAN_LIMITS.max.postsPerDay} API posts per day, credit-free`,
    campaignLabel(PLAN_LIMITS.max.campaigns),
    `${PLAN_LIMITS.max.refreshesPerDay} view refreshes per day`,
    `${MONTHLY_CREDIT_ALLOTMENT.MAX} credits a month for premium posting & editing`,
    `${INCLUDED_BOOSTED_CAMPAIGNS.MAX} boosted campaigns included`,
    "Google Drive batch import",
    "Video inspiration scraper",
    "AI research agent",
    ...MAX_ONLY_BENEFIT_LABELS.slice(2),
  ],
};

/**
 * The two-rails sentence, re-exported for the pricing surfaces.
 *
 * It lives in lib/plan-features.ts beside the table it explains
 * ({@link import("./plan-features").PLAN_RAILS_SUMMARY}) and is surfaced here
 * because every consumer — the landing page, /pricing and /pricing/decide —
 * already imports this module for `PRICING` and would otherwise reach for a
 * second import or, far more likely, retype the sentence.
 *
 * ⚠️ IT IS THE SINGLE MOST LOAD-BEARING LINE ON ANY PRICING SURFACE. Without
 * it a buyer reads "90 credits" as their posting budget, concludes LITE's
 * 40/day and PRO's 60/day are somehow credit-funded, and prices the whole
 * product wrong. API posting is free on every plan; credits buy the phone farm
 * and editing, nothing else.
 */
export { PLAN_RAILS_SUMMARY };

/**
 * Features explicitly absent on LITE (landing card footer).
 *
 * Renamed from `PLAN_LANDING_NOT_INCLUDED_FREE`: the card it renders is now
 * the LITE card, because the Free card was removed from the pricing surfaces
 * entirely. "Daily view refreshes" is new to the list and is not a regression —
 * `PLAN_LIMITS.lite.refreshesPerDay` is 0 and both refresh entry points enforce
 * that, so omitting it was the dishonest option.
 */
export const PLAN_LANDING_NOT_INCLUDED_LITE = [
  "Daily view refreshes",
  "Google Drive batch import",
  "Video inspiration scraper",
  "Research agent",
] as const;
