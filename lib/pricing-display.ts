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
import { PLAN_LIMITS } from "./plan-features";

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
 * Pricing surfaces frame subscriptions in UGC videos, not dollars: a UGC
 * video runs ~$25, so "Max = 4 UGC videos/mo" (owner directive 2026-07-02).
 */
export const UGC_VIDEO_RATE = 25;

/** Whole-video equivalent of a monthly price ("$99 ≈ 4 UGC videos"). */
export function vidsForPrice(monthlyPrice: number): number {
  return Math.max(1, Math.round(monthlyPrice / UGC_VIDEO_RATE));
}


/**
 * Earning-potential estimate shown on the pricing cards + landing page.
 *
 * Model (confirmed by product — "reinvest saved time"):
 *   RippleUGC automates upload + cross-platform posting,
 *   saving ~15 min per video. Filming + editing a video takes ~under an hour.
 *   The time you save is reinvested into producing MORE videos, each paying
 *   ~$40 (a realistic entry UGC rate).
 *
 * Base volume = (brands the tier's customer is modelled as serving) × 3
 * videos/brand/day, capped at the plan's daily post limit. The brand counts are
 * {@link EARNINGS_MODELLED_BRANDS} — read its docblock before touching them;
 * they are deliberately NOT `PLAN_LIMITS[tier].campaigns`, which went unlimited
 * on 2026-08-08. The daily cap no longer binds on any tier (3 < 40, 9 < 60,
 * 30 < 100), so the raise moved no earnings figure at all.
 * Yields roughly $500 (Lite) / $1,500 (Pro) /
 * $5,000 (Max) per month. All figures are rough, conservative "up to"
 * estimates — payPerVideo kept deliberately low so the headline isn't
 * over-promising.
 *
 * `free` is still accepted as an INPUT (it is a real internal plan a lapsed
 * trial resolves to, and admin/reporting surfaces may compute against it) —
 * but it is never DISPLAYED as a purchasable option. See {@link SOLD_TIERS}.
 */
export const EARNINGS_ASSUMPTIONS = {
  videosPerBrandPerDay: 3,
  filmMinutesPerVideo: 54,
  /** Upload + cross-posting time RippleUGC removes per video. */
  minutesSavedPerVideo: 15,
  payPerVideo: 20,
  daysPerMonth: 30,
} as const;

export interface PlanEarnings {
  /** Brands (campaigns) the plan allows. */
  brands: number;
  /** Videos/day after capping campaigns×3 at the daily post limit. */
  videosPerDay: number;
  hoursSavedPerMonth: number;
  /** Extra videos you can film with the reclaimed time, per month. */
  extraVideosPerMonth: number;
  /** Additional monthly earning potential, in whole dollars. */
  monthlyEarnings: number;
}

/**
 * How many brands the EARNINGS MODEL assumes a creator on each tier is working
 * with. ⚠️ NOT a cap — `PLAN_LIMITS[tier].campaigns` is `Infinity` on every sold
 * tier since 2026-08-08, because a normal campaign is API posting only and costs
 * Ripple nothing.
 *
 * ═══ WHY THIS EXISTS AT ALL, AND WHY THE OLD NUMBERS ═══════════════════════
 * The model used to read `PLAN_LIMITS[tier].campaigns` directly. When that
 * became `Infinity`, `Math.min(brands × 3, postsPerDay)` collapsed to
 * `postsPerDay` and the headline claim for LITE jumped from ~$500/month to over
 * $6,000 — a $49 plan advertising six thousand dollars a month because a CAP was
 * removed. That is a lie the arithmetic tells on its own, which is exactly the
 * class of thing this file's header warns about.
 *
 * The numbers below are the ones the published figures ($500 / $1,500 / $5,000)
 * were derived from, frozen at the moment the caps went away. Freezing them is
 * not nostalgia: **a campaign slot was never what limited a creator's output —
 * FILMING TIME is**, and the model's whole premise is reinvested time. Removing
 * an administrative cap does not give anybody more hours, so the estimate must
 * not move. `free` is included because it is a real internal state the model
 * still accepts as input.
 *
 * If the owner ever wants these raised, that is a MARKETING decision about how
 * many brands a tier's customer realistically serves — it is not derivable from
 * the plan limits any more, and it must not be re-derived from them.
 */
export const EARNINGS_MODELLED_BRANDS: Readonly<
  Record<"free" | SoldTier, number>
> = Object.freeze({ free: 1, lite: 1, pro: 3, max: 10 });

export function computePlanEarnings(plan: "free" | SoldTier): PlanEarnings {
  const limits = PLAN_LIMITS[plan];
  const a = EARNINGS_ASSUMPTIONS;
  const brands = EARNINGS_MODELLED_BRANDS[plan];
  const videosPerDay = Math.min(
    brands * a.videosPerBrandPerDay,
    limits.postsPerDay,
  );
  const minutesSavedPerMonth =
    videosPerDay * a.minutesSavedPerVideo * a.daysPerMonth;
  const hoursSavedPerMonth = Math.round(minutesSavedPerMonth / 60);
  const extraVideosPerMonth = Math.round(
    minutesSavedPerMonth / a.filmMinutesPerVideo,
  );
  const monthlyEarnings = extraVideosPerMonth * a.payPerVideo;
  return {
    brands,
    videosPerDay,
    hoursSavedPerMonth,
    extraVideosPerMonth,
    monthlyEarnings,
  };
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
  // ⚠️ PRO and MAX have the SAME feature access as of 2026-08 (owner
  // directive; see the PRO-vs-MAX note in lib/plan-features.ts). So neither
  // tagline may name a feature as its differentiator any more — MAX's used to
  // read "Maximum reach & the AI research agent", which is now a feature PRO
  // has too. What still separates them is VOLUME: credits (90 vs 190,
  // lib/credits/plans.ts) and the PLAN_LIMITS caps.
  pro: "Every feature, at Pro volume.",
  max: "Every feature, at maximum volume.",
};

/** Three bullet highlights per tier — derived from PLAN_LIMITS. */
export const PLAN_CARD_HIGHLIGHTS: Record<SoldTier, readonly string[]> = {
  lite: [
    campaignLabel(PLAN_LIMITS.lite.campaigns),
    `${PLAN_LIMITS.lite.postsPerDay} posts / day`,
    "Manual upload only",
  ],
  // PRO and MAX list the SAME third bullet on purpose (2026-08): the research
  // agent is no longer a MAX-only feature, so using it as MAX's differentiator
  // would advertise a distinction that no longer exists.
  pro: [
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.postsPerDay} posts / day`,
    "AI research agent",
  ],
  max: [
    campaignLabel(PLAN_LIMITS.max.campaigns),
    `${PLAN_LIMITS.max.postsPerDay} posts / day`,
    "AI research agent",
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
    `${PLAN_LIMITS.pro.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes per day`,
    "Google Drive batch import",
    "Video inspiration scraper",
    "AI research agent",
  ],
  max: [
    `${PLAN_LIMITS.max.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.max.campaigns),
    `${PLAN_LIMITS.max.refreshesPerDay} view refreshes per day`,
    "Google Drive batch import",
    "Video inspiration scraper",
    "AI research agent",
  ],
};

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
