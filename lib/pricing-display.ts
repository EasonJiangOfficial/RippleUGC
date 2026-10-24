/**
 * Centralized DISPLAY pricing for the pricing + trial-decision surfaces.
 *
 * IMPORTANT: these are display-only numbers. The actual charge comes from
 * Stripe via the price IDs mapped in lib/stripe.ts — the checkout route
 * sends { tier, interval } and Stripe bills the real amount. Keep these in
 * sync with the Stripe dashboard prices.
 *
 * ═══ CURRENT DECISION — owner, 2026-10-23: THE NEW LITE ═════════════════════
 * Boosted posting has ended, and PRO and MAX are the pre-V2 prices (commit
 * 5280b18a0, the 2026-07-02 price raise). LITE is the new $29 plan (owner,
 * 2026-10-23: *"there should be a lite plan for $29"*):
 *
 *   LITE $29 a month, or $24 a month billed yearly ($288 a year)
 *   PRO  $69 a month, or $49 a month billed yearly ($588 a year)
 *   MAX  $99 a month, or $79 a month billed yearly ($948 a year)
 *
 * The Lite yearly price is the orchestrator's default; the owner may adjust
 * it. Lite subscribers from before 2026-10-23 keep paying the old $49 / $528
 * Lite prices on Stripe (owner, "1. A"); these are the prices SOLD now.
 *
 * The tiers SOLD are LITE, PRO and MAX ({@link SOLD_TIERS}). Owner,
 * 2026-10-23: *"make sure lite plan is still a thing and shows up on landing
 * page, also get rid of the typeform thing and just show the pricing cards"*.
 * Existing PRO/MAX subscribers on the retired V2 prices move to these prices
 * at their next renewal (lib/stripe/subscription-price-restore.ts).
 *
 * CREDITS ARE NOT SOLD WITH A PLAN. Owner, 2026-10-23: *"Just offer editing
 * services for Pro and Max. Don't offer any credits."* No plan card prints a
 * credit count; PRO and MAX say "Video editing done for you". (Credit packs
 * for extra edits are a separate purchase, not a plan feature.)
 *
 * FREE is NOT a sold tier and must never be added. It survives only as an
 * INTERNAL, COMPUTED terminal state ("no active subscription" → no access)
 * that `effectivePlan` returns for a lapsed trial, a Stripe lapse, or a
 * provisioned coaching account (spec Q17: FREE is "NOT a purchasable tier").
 *
 * ═══ THE ANNUAL DISCOUNT IS PER-TIER ═══════════════════════════════════════
 * The restored prices imply PRO 29% off and MAX 20% off. They are what the
 * owner's old plans charged, so they are restored as they were, not re-ranked.
 * {@link YEARLY_MONTHLY_PRICE} and {@link ANNUAL_DISCOUNT_PERCENT} are entered
 * TOGETHER, and `annualise()` recomputes the discount the prices imply and
 * throws at import time if it disagrees with the declared one. `yearlyTotal`
 * is always DERIVED (`yearlyMonthly × 12`), never a second hand-typed figure.
 */
import {
  computePlanCeiling,
  type PlanCeiling,
} from "@/lib/landing/earnings-flow";
import { MAX_ONLY_BENEFIT_LABELS } from "@/lib/plan/max-benefits";
import { PLAN_LIMITS, type PlanFeature } from "./plan-features";

/**
 * A tier that has a DISPLAY price. Every member is on sale ({@link SOLD_TIERS}).
 * `free` is not a member, so adding a `free` key to any record is a TYPE ERROR.
 */
export type SoldTier = "lite" | "pro" | "max";

/**
 * The tiers that are actually SOLD: LITE, PRO and MAX (owner, 2026-10-23).
 * `free` is deliberately absent; see the module header. Order is ascending,
 * and it is the display order on every pricing surface.
 */
export const SOLD_TIERS: readonly SoldTier[] = ["lite", "pro", "max"];

/* ═══ TIER INHERITANCE — "Everything in Pro, plus:" ═══════════════════════
 *
 * Owner, 2026-09-03: a higher card says "Everything in {tier below}" and then
 * lists only what differs, a changed NUMBER included. Both helpers below
 * compute the difference from the same data the cards render, so changing a
 * limit in `PLAN_LIMITS` moves the cards on its own.
 *
 * LITE is the entry tier and lists its features in full; PRO says
 * "Everything in Lite, plus:" and MAX "Everything in Pro, plus:".
 */

/** The tier one step down the ladder, or `null` for the entry tier. */
export const TIER_BELOW: Readonly<Record<SoldTier, SoldTier | null>> = {
  lite: null,
  // Lite is sold again and sits strictly below Pro (2026-10-23), so Pro
  // inherits from it, as it did before Lite went off sale.
  pro: "lite",
  max: "pro",
};

/**
 * The plan names AS THE CARDS SAY THEM in the inheritance line.
 *
 * ⚠️ SHORT, not the full card headings ("Ripple Lite", "Creator Pro", "Ripple
 * Max"). The owner wrote the sentence himself — "Everything in Lite, plus:" —
 * and a card that says "Everything in Ripple Lite, plus:" is a different
 * sentence from the one that was approved.
 */
export const TIER_SHORT_NAME: Readonly<Record<SoldTier, string>> = {
  lite: "Lite",
  pro: "Pro",
  max: "Max",
};

/**
 * "Everything in Lite, plus:" — or `null` on the entry tier, which lists its
 * features in full because it inherits from nothing.
 *
 * ⛔ NO EM DASH, and there never may be one: `__tests__/copy/no-emdash-ui.test.ts`.
 */
export function tierInheritLine(tier: SoldTier): string | null {
  const below = TIER_BELOW[tier];
  return below ? `Everything in ${TIER_SHORT_NAME[below]}, plus:` : null;
}

/**
 * The comparison-table rows this tier must state on its own card: the ones
 * whose value or inclusion DIFFERS from the tier below, plus every row the
 * tier LACKS.
 *
 * ═══ WHY A ✗ ROW IS ALWAYS KEPT, EVEN WHEN THE TIER BELOW LACKS IT TOO ════
 * "Research agent" is `false` on both Lite and Pro, so by the pure delta rule
 * it would vanish from the Pro card — and a creator comparing Pro against Max
 * would have no way to learn Pro still does not have it. Absences are what a
 * card is compared ON, so they are not inheritable. The ✓ rows are the ones
 * "Everything in {tier}, plus:" is a promise about; the ✗ rows sit in their
 * own group below it (`app/pricing/page.tsx` sorts them last already, per the
 * owner's 2026-08-31 ruling) under their own heading, so the promise and the
 * absences are never read as one list.
 */
export function tierDeltaFeatures<T extends PlanFeature>(
  features: readonly T[],
  tier: SoldTier,
): T[] {
  const below = TIER_BELOW[tier];
  return features.filter(
    (f) => below === null || f[tier] === false || f[tier] !== f[below],
  );
}

/**
 * The INDEXES of `byTier[tier]` a card must still print — the bullets the tier
 * below does not already state word for word.
 *
 * Indexes, not strings, because the landing page renders the TRANSLATED
 * bullets (`planIncluded`) while only the English source can be compared. The
 * two arrays are the same length and the same order by construction, and
 * `lib/i18n/__tests__/landing-pricing-copy-matches-source.test.ts` is what
 * keeps them that way.
 */
export function tierDeltaBulletIndexes(
  byTier: Readonly<Record<SoldTier, readonly string[]>>,
  tier: SoldTier,
): number[] {
  const below = TIER_BELOW[tier];
  const inherited = new Set(below ? byTier[below] : []);
  return byTier[tier]
    .map((bullet, i) => (inherited.has(bullet) ? -1 : i))
    .filter((i) => i >= 0);
}

/** Months in a year. Named so the annual math reads as arithmetic, not magic. */
export const MONTHS_PER_YEAR = 12;

export interface TierDisplayPrice {
  monthly: number;
  /** Effective per-month price when billed yearly. */
  yearlyMonthly: number;
  /** Total charged once per year. Always `yearlyMonthly × 12`, never a second hand-typed figure. */
  yearlyTotal: number;
  /** This tier's declared annual discount off `monthly × 12`, as a whole percent. */
  annualDiscountPercent: number;
}

/** Monthly list price per tier — owner, 2026-10-21: "Old plans exactly"; LITE $29 (owner, 2026-10-23). */
export const MONTHLY_LIST_PRICE: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 29,
    pro: 69,
    max: 99,
  });

/**
 * Yearly effective PER-MONTH price per tier, entered right beside
 * {@link MONTHLY_LIST_PRICE} so both halves of one decision read together.
 *
 * Yearly totals this implies (`× 12`, what Stripe must actually bill):
 * LITE $288, PRO $588, MAX $948.
 */
export const YEARLY_MONTHLY_PRICE: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 24,
    pro: 49,
    max: 79,
  });

/**
 * The discount each tier is DECLARED to carry off `monthly × 12`, as a whole
 * percent. `annualise()` recomputes it from the prices and throws at import
 * time on a mismatch, so editing one number without the other crashes.
 *
 * lite (29-24)/29 = 17.24% -> 17, pro (69-49)/69 = 28.99% -> 29,
 * max (99-79)/99 = 20.20% -> 20.
 */
export const ANNUAL_DISCOUNT_PERCENT: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 17,
    pro: 29,
    max: 20,
  });

/** The largest declared discount on a tier — for "up to N% off" copy that can't claim one number for every tier. */
export const ANNUAL_DISCOUNT_PERCENT_MAX = Math.max(
  ...SOLD_TIERS.map((tier) => ANNUAL_DISCOUNT_PERCENT[tier]),
);

/**
 * Combine one tier's monthly + declared yearly-monthly price into a full
 * {@link TierDisplayPrice}, asserting the declared discount actually matches
 * what the numbers imply.
 */
function annualise(tier: SoldTier): TierDisplayPrice {
  const monthly = MONTHLY_LIST_PRICE[tier];
  const yearlyMonthly = YEARLY_MONTHLY_PRICE[tier];
  const yearlyTotal = yearlyMonthly * MONTHS_PER_YEAR;
  const computedDiscountPercent = Math.round(
    (1 - yearlyTotal / (monthly * MONTHS_PER_YEAR)) * 100,
  );
  const declaredDiscountPercent = ANNUAL_DISCOUNT_PERCENT[tier];
  if (computedDiscountPercent !== declaredDiscountPercent) {
    throw new Error(
      `pricing-display: ${tier} YEARLY_MONTHLY_PRICE ($${yearlyMonthly}/mo, $${yearlyTotal}/yr) implies ` +
        `${computedDiscountPercent}% off, but ANNUAL_DISCOUNT_PERCENT.${tier} declares ${declaredDiscountPercent}%. ` +
        `Update one to match the other — this is the drift guard, not a bug.`,
    );
  }
  return {
    monthly,
    yearlyMonthly,
    yearlyTotal,
    annualDiscountPercent: declaredDiscountPercent,
  };
}

export const PRICING: Record<SoldTier, TierDisplayPrice> = {
  lite: annualise("lite"),
  pro: annualise("pro"),
  max: annualise("max"),
};

/**
 * Render a price for display: `"69"` for a whole-dollar amount, `"107.50"`
 * when there are cents. Without this, a `107.5` would render with one decimal,
 * the classic "looks like a bug" pricing typo.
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
 * ⬅️ `UGC_VIDEO_RATE` AND `vidsForPrice` ARE DELETED (2026-09-10). Owner,
 * 2026-09-04: *"Honestly instead of framing it as charging per UGC video, just
 * use the actual price because if they filled out the form they can see the
 * potential earnings they have."* That ruling landed on the landing cards in
 * c7866a6f and was never carried to `/pricing/decide` or `/pricing`, which kept
 * printing `vidsForPrice(monthly)` at 44px as the headline. Both now print the
 * PRICE, so the last two callers are gone and the helper with them.
 *
 * ⛔ DO NOT REINTRODUCE THEM. Two measured reasons, either one sufficient:
 *
 *  1. THE HEADLINE MOVED WITH THE BILLING TOGGLE. `vidsForPrice` was fed the
 *     INTERVAL price, so Pro read "6 UGC videos /mo" on Monthly and "5" on
 *     Yearly — a 44px number that shrank while nothing about the plan changed,
 *     which is exactly why it read as an allowance instead of a price.
 *  2. THE SECONDARY LINE WAS ARITHMETICALLY FALSE IN ALL SIX CASES. "the price
 *     of N UGC videos at $25 each" rounds, so it claimed $349 = 14 × $25 =
 *     $350, $119 = 5 × $25 = $125, $49 = 2 × $25 = $50, and so on. Never once
 *     the truth, and it sat under the price it was contradicting.
 *
 * The $25 video is NOT gone — it was never this constant's to own.
 * `FLOW_DEFAULTS.basePayPerVideo` (lib/landing/earnings-flow.ts) is the one
 * base-pay figure the earnings model and the typeform both read, and
 * `UGC_VIDEO_RATE` only ever duplicated it (the old
 * `lib/__tests__/pricing-earnings.test.ts` asserted the two were equal, which
 * is the tell). A source-level guard walking all three pricing surfaces lives
 * in `app/__tests__/pricing-surfaces-say-the-price.test.ts`.
 */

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
 * The headline figures follow `PLAN_LIMITS` (deals and posts a day), so they
 * moved with the 2026-10-21 restore of the pre-V2 limits; if they look wrong
 * that is a decision about the INPUTS in earnings-flow.ts, not a rounding to
 * apply here.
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

/** The UGC Deals bullet on every pricing card. `Infinity` reads "Unlimited". */
function campaignLabel(count: number): string {
  // "UGC Deal" is production's product-wide rename of "campaign" (2026-08).
  const amount = count === Infinity ? "Unlimited" : String(count);
  return `${amount} ${count === 1 ? "UGC Deal" : "UGC Deals"}`;
}

/**
 * Short taglines shown under plan names on decide + landing surfaces.
 *
 * Keyed by {@link SoldTier}, so `free` is a TYPE ERROR to add. Every claim is a
 * row in PLAN_FEATURES or a number in PLAN_LIMITS for that tier.
 */
export const PLAN_CARD_TAGLINES: Record<SoldTier, string> = {
  lite: "Auto-posting and Google Drive batch import.",
  pro: "Auto-posting, the inspiration library, and video editing done for you.",
  // ⛔ NO FIGURES IN A TAGLINE (owner, 2026-10-20: "dont have ui repeating
  // same info multiple times"). The card's own rows state the deal cap and
  // posts a day; a number here was the same figure twice on one card.
  max: "More UGC deals, more posts a day, and the AI research agent.",
};

/**
 * Three bullet highlights per tier — derived from PLAN_LIMITS, never
 * hand-written.
 */
export const PLAN_CARD_HIGHLIGHTS: Record<SoldTier, readonly string[]> = {
  lite: [
    campaignLabel(PLAN_LIMITS.lite.campaigns),
    `${PLAN_LIMITS.lite.postsPerDay} posts / day`,
    "Google Drive batch import",
  ],
  pro: [
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    `${PLAN_LIMITS.pro.postsPerDay} posts / day`,
    "Video editing done for you",
  ],
  max: [
    campaignLabel(PLAN_LIMITS.max.campaigns),
    `${PLAN_LIMITS.max.postsPerDay} posts / day`,
    "Video editing done for you",
  ],
};

/**
 * Full included-feature lists for the pricing cards. Every number is DERIVED
 * from PLAN_LIMITS; every feature is a row the tier holds in PLAN_FEATURES.
 *
 * MAX's list is a strict superset of PRO's: a bullet written word for word on
 * both is inherited under "Everything in Pro, plus:" (tierDeltaBulletIndexes),
 * so a feature added to one list without the other is how a card starts lying.
 */
export const PLAN_LANDING_INCLUDED: Record<SoldTier, readonly string[]> = {
  lite: [
    `${PLAN_LIMITS.lite.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.lite.campaigns),
    "Auto-post to Instagram, TikTok, YouTube & Facebook",
    `${PLAN_LIMITS.lite.refreshesPerDay} view refresh per day`,
    "Google Drive batch import",
  ],
  pro: [
    `${PLAN_LIMITS.pro.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.pro.campaigns),
    "Auto-post to Instagram, TikTok, YouTube & Facebook",
    `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes per day`,
    "Google Drive batch import",
    "Video inspiration scraper",
    // Owner, 2026-09-04: *"Editing is only included in the Pro and Max plans"*.
    "Video editing done for you",
  ],
  max: [
    `${PLAN_LIMITS.max.postsPerDay} posts per day`,
    campaignLabel(PLAN_LIMITS.max.campaigns),
    "Auto-post to Instagram, TikTok, YouTube & Facebook",
    `${PLAN_LIMITS.max.refreshesPerDay} view refreshes per day`,
    "Google Drive batch import",
    "Video inspiration scraper",
    // MAX is the only tier with the research agent (owner, 2026-08-31).
    "AI research agent",
    // The registry's first three entries (posts, research agent, refreshes) are
    // already stated above in this card's own words; anything after them is a
    // MAX-only benefit with no other bullet.
    ...MAX_ONLY_BENEFIT_LABELS.slice(3),
    "Video editing done for you",
  ],
};

/**
 * Features absent on LITE, stated as the CAPABILITY the buyer misses. The
 * research agent is deliberately absent (owner, 2026-09-02: *"It should
 * not mention not having the ripple agent."*); the comparison table states it.
 */
export const PLAN_LANDING_NOT_INCLUDED_LITE = [
  "Video editing (auto-editing and editor requests)",
  "Video inspiration library",
] as const;

/**
 * What PRO does not include — the MAX-only rows of PLAN_FEATURES. MAX has no
 * list.
 */
export const PLAN_LANDING_NOT_INCLUDED_PRO = [
  "AI research agent",
] as const;

/**
 * ═══ THE SHORT PLAN CARDS' LISTS (owner, 2026-09-04: "simpler … no one wants
 * to read all this") ═══════════════════════════════════════════════════════
 *
 * A card is: the name, the monthly price, at most FIVE short noun lines, and
 * the things the tier above adds. Every number is DERIVED from `PLAN_LIMITS`,
 * the record the app enforces. No line states a credit count.
 */
export const PLAN_CARD_LINES: Readonly<
  Record<SoldTier, { get: readonly string[]; not: readonly string[] }>
> = {
  lite: {
    get: [
      `${PLAN_LIMITS.lite.postsPerDay} posts a day`,
      `${PLAN_LIMITS.lite.campaigns} ${PLAN_LIMITS.lite.campaigns === 1 ? "UGC deal" : "UGC deals"}`,
      "Instagram, TikTok, YouTube, Facebook",
      `${PLAN_LIMITS.lite.refreshesPerDay} view refresh a day`,
      "Google Drive batch import",
    ],
    not: ["Video editing"],
  },
  pro: {
    get: [
      `${PLAN_LIMITS.pro.postsPerDay} posts a day`,
      `${PLAN_LIMITS.pro.campaigns} UGC deals`,
      `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes a day`,
      "Video editing done for you",
      "Inspiration library",
    ],
    not: ["AI research agent"],
  },
  max: {
    get: [
      `${PLAN_LIMITS.max.postsPerDay} posts a day`,
      `${PLAN_LIMITS.max.campaigns} UGC deals`,
      `${PLAN_LIMITS.max.refreshesPerDay} view refreshes a day`,
      "Video editing done for you",
      "AI research agent",
    ],
    not: [],
  },
};

/**
 * The phone-posting row on each short plan card, by shared source index.
 * Boosted phone posting has ended, so no card has one and this is -1 on every
 * tier. Kept because the card renderers still call it.
 */
export function phonePostingLineIndex(
  plan: SoldTier,
  section: "get" | "not",
): number {
  return PLAN_CARD_LINES[plan][section].findIndex((line) =>
    /phone post/i.test(line),
  );
}

/**
 * ⛳ PRODUCTION'S LANDING-PAGE EARNINGS ASSUMPTIONS, KEPT.
 *
 * V2 replaced this record with the richer flow in lib/landing/earnings-flow.ts
 * (`PLAN_CEILINGS`, `computePlanEarnings`), and the catch-up merge dropped the
 * old constant while production's `app/page.tsx` still reads three fields off
 * it directly. Deleting it 500s the landing page, so it stays until the landing
 * page is ported to `earnings-flow`. The numbers are production's, unchanged.
 */
export const EARNINGS_ASSUMPTIONS = {
  videosPerBrandPerDay: 3,
  filmMinutesPerVideo: 54,
  /** Upload + cross-posting time RippleUGC removes per video. */
  minutesSavedPerVideo: 15,
  payPerVideo: 20,
  daysPerMonth: 30,
} as const;

/**
 * Back-compat alias of {@link PLAN_LANDING_NOT_INCLUDED_LITE}.
 *
 * FREE is no longer a sold tier — LITE took its slot on every pricing surface
 * (lib/plan-features.ts) — but production's `app/page.tsx` still imports the
 * old name for the entry card's footer. Same list, so the two surfaces cannot
 * drift; drop this once the landing page reads the LITE name.
 */
export const PLAN_LANDING_NOT_INCLUDED_FREE = PLAN_LANDING_NOT_INCLUDED_LITE;
