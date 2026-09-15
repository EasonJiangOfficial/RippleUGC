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
 * Monthly list prices: LITE $49, PRO $149, MAX $349.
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
 * ═══ THE ANNUAL DISCOUNT IS NOW PER-TIER, AND DELIBERATELY UNEQUAL ══════════
 * Owner, 2026-08-14: the previous "one rule, same discount on every tier"
 * scheme (2 months free, i.e. yearly = monthly × 10 ÷ 12) is retired. The
 * owner picked three yearly per-month prices directly and they do NOT reduce
 * to one shared rate — and that is intentional: discount RISES with tier, so
 * a MAX subscriber has a bigger annual incentive than a LITE one. See
 * {@link YEARLY_MONTHLY_PRICE} for the hand-entered figures and
 * {@link ANNUAL_DISCOUNT_PERCENT} for the declared discount each one implies.
 *
 * This is exactly the shape the OLD scheme (2026-07-02) broke on: three
 * hand-written yearly literals that silently drifted to different, UNRANKED
 * discounts per tier (Pro ~29% off, Max only ~20% — Pro discounted MORE than
 * the tier above it, an accident nobody chose) — and nothing caught it,
 * because there was no rule to violate. The fix then was to force one shared
 * rule. The fix now is different because the input changed: the owner wants
 * per-tier discounts on purpose. So the protection moves from "all three
 * discounts must be equal" to two assertions that still catch an accident:
 *
 *   1. {@link YEARLY_MONTHLY_PRICE} and {@link ANNUAL_DISCOUNT_PERCENT} are
 *      hand-entered TOGETHER, right next to each other, so a reader sees both
 *      halves of the same decision in one place — never a lone price with no
 *      stated discount to check it against.
 *   2. `annualise()` below COMPUTES the discount implied by
 *      `YEARLY_MONTHLY_PRICE` and throws at import time if it doesn't match
 *      the declared {@link ANNUAL_DISCOUNT_PERCENT}. Editing one number
 *      without the other is the exact failure mode that went undetected
 *      before; now it is a crash, not a silent drift.
 *
 * `yearlyTotal` is still DERIVED (`yearlyMonthly × 12`), never a second
 * hand-typed figure — that half of the old rule stands. Do not reintroduce a
 * hand-written `yearlyTotal`.
 *
 * A THIRD invariant is asserted in `lib/__tests__/pricing-v2-tiers.test.ts`,
 * outside this file because it is a test, not a load-time guard: the declared
 * discounts must be STRICTLY ASCENDING, lite < pro < max. That is a product
 * decision ("higher tiers get a bigger annual incentive"), and it is exactly
 * the kind of relationship that can invert silently when someone edits one
 * tier's number later without checking the other two.
 */
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import {
  computePlanCeiling,
  type PlanCeiling,
} from "@/lib/landing/earnings-flow";
import {
  BOOSTED_CAMPAIGN_CEILING,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { MAX_ONLY_BENEFIT_LABELS } from "@/lib/plan/max-benefits";
import {
  PLAN_LIMITS,
  PLAN_RAILS_SUMMARY,
  type PlanFeature,
} from "./plan-features";

/**
 * The tiers that are actually SOLD. `free` is deliberately absent — see the
 * module header. Order is ascending, and it is the display order on every
 * pricing surface.
 */
export const SOLD_TIERS = ["lite", "pro", "max"] as const;

/** A tier a customer can buy. Never includes `free`. */
export type SoldTier = (typeof SOLD_TIERS)[number];

/* ═══ TIER INHERITANCE — "Everything in Lite, plus:" ══════════════════════
 *
 * Owner, 2026-09-03, on the plan cards: *"There are too many items for Pro
 * and Max. Instead of restating everything that the previous plans have, they
 * should just say 'everything in Lite' or 'everything in Pro' and then
 * whatever is different, obviously list that."*
 *
 * ⚠️ "DIFFERS" INCLUDES A CHANGED NUMBER, NOT ONLY A NEW FEATURE. UGC Deals,
 * API auto-posting and Daily view refreshes exist on all three tiers with
 * DIFFERENT values (3/5/Unlimited, 40/60/100 a day, 1/3/5 a day). Those are
 * upgrades, and "everything in Lite" alone would wrongly promise Pro is stuck
 * at Lite's numbers — so a row whose VALUE moved is a delta and is listed.
 *
 * ⛔ NOTHING IS HAND-AUTHORED. Both helpers below take the SAME data the
 * cards already render (`PLAN_FEATURES` for `/pricing`, `PLAN_LANDING_INCLUDED`
 * for the landing cards) and compute the difference against the tier below, so
 * changing a limit in `PLAN_LIMITS` moves the cards on its own. A second table
 * of "what each tier includes" is exactly the drift this repo keeps paying for.
 */

/** The tier one step down the ladder, or `null` for the entry tier. */
export const TIER_BELOW: Readonly<Record<SoldTier, SoldTier | null>> = {
  lite: null,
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

/**
 * Monthly list price per sold tier — hand-entered, unchanged by the 2026-08-14
 * per-tier-yearly rewrite.
 */
export const MONTHLY_LIST_PRICE: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 49,
    pro: 149,
    max: 349,
  });

/**
 * Yearly effective PER-MONTH price per sold tier — owner's final figures,
 * signed off 2026-08-14. Hand-entered, and deliberately sits right next to
 * {@link MONTHLY_LIST_PRICE} above it so the two halves of one pricing
 * decision — what it costs monthly, what it costs yearly — are readable
 * together instead of scattered.
 *
 * Yearly totals this implies (`× 12`, what Stripe must actually bill):
 * LITE $528, PRO $1,428, MAX $3,108.
 */
export const YEARLY_MONTHLY_PRICE: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 44,
    pro: 119,
    max: 259,
  });

/**
 * The discount each tier is DECLARED to carry off `monthly × 12`, as a whole
 * percent, hand-entered ALONGSIDE {@link YEARLY_MONTHLY_PRICE} above. This is
 * the guard: `annualise()` below recomputes the discount `YEARLY_MONTHLY_PRICE`
 * actually implies and throws at import time if it disagrees with what's
 * declared here. Editing one without the other — the exact failure mode that
 * went undetected in the pre-2026-07-31 scheme — now crashes instead of
 * silently drifting.
 *
 * lite (49-44)/49 = 10.20% -> 10, pro (149-119)/149 = 20.13% -> 20,
 * max (349-259)/349 = 25.79% -> 26. Strictly ascending, lite < pro < max
 * (owner decision, 2026-08-14: higher tiers get a bigger annual incentive).
 * Also asserted in `lib/__tests__/pricing-v2-tiers.test.ts`.
 */
export const ANNUAL_DISCOUNT_PERCENT: Readonly<Record<SoldTier, number>> =
  Object.freeze({
    lite: 10,
    pro: 20,
    max: 26,
  });

/** The single largest declared discount — for "up to N% off" style copy that can't claim one number for all three tiers. */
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
function campaignLabel(count: number, boostedCeiling: number): string {
  // "UGC Deal" is production's product-wide rename of "campaign" (2026-08).
  const amount = count === Infinity ? "Unlimited" : String(count);
  const noun = count === 1 ? "UGC Deal" : "UGC Deals";
  // ⛳ ", boosted or normal" — OWNER, 2026-09-02, his own words for the rule:
  // *"limit the pro UGC deals to Just Five total, boosted or normal"*. It is
  // here because this bullet and the boosted bullet that now sits DIRECTLY
  // beneath it count the SAME objects, and without the suffix the pair reads as
  // a contradiction — which is exactly what the owner reported: *"it says
  // 'unlimited UGC deals' and then it says 'three UGC deals'"*.
  //
  // ⛔ ONLY WHEN THE TIER CAN ACTUALLY BOOST. LITE's boosted ceiling is 0
  // (lib/plan/boosted-campaigns.ts), so "boosted or normal" on the Lite card
  // would offer a rail that tier cannot reach at any price.
  return boostedCeiling > 0 ? `${amount} ${noun}, boosted or normal` : `${amount} ${noun}`;
}

/**
 * Short taglines shown under plan names on decide + landing surfaces.
 *
 * Keyed by {@link SoldTier}, so `free` is not merely omitted — it is a TYPE
 * ERROR to add. That is the mechanism that keeps the "no $0 tier on sale"
 * decision from eroding one surface at a time.
 */
export const PLAN_CARD_TAGLINES: Record<SoldTier, string> = {
  // ⬅️ REWRITTEN AGAIN 2026-08-31. It read "Every feature. No credits, no
  // boosted campaigns." and the first two words stopped being true the day the
  // owner narrowed the research agent to MAX: *"allow the new pro plan to have
  // the inspiration page but don't allow them to have the ripple agent"*. LITE
  // moved with PRO, so "every feature" now over-promises on the one axis a LITE
  // buyer would most notice.
  //
  // (The 2026-08-15 rewrite before it fixed the opposite defect: the tagline
  // then read "Auto-posting essentials. No credits, no inspiration tools.",
  // which denied the inspiration library LITE had just been given.)
  //
  // What is stated now is what LITE genuinely HAS — auto-posting and the whole
  // inspiration library, both `lite: true` in PLAN_FEATURES — and the same pair
  // of real absences the Pro card sells against: boosted campaigns and the
  // credits that buy editing + premium posting. The corner help bot and
  // /support are on every plan, so they are not a tier claim.
  // ⬅️ "campaigns" -> "UGC Deals" (2026-09-02). The bullets on this very card
  // were relabelled the same day, so the tagline was the last line making one
  // card call the same thing by two names. Repo rule: the UI says UGC Deal,
  // never campaign. It survived because
  // __tests__/no-user-facing-campaign-copy.guard.test.ts skips PLAIN string
  // literals in `.ts` files entirely — see the report; the guard's hole, not
  // an exemption.
  // ⬅️ REWRITTEN AGAIN 2026-09-03, AND FOR THE THIRD TIME BY THE SAME MECHANISM:
  // the tagline named a feature the tier had just lost. It read "Auto-posting
  // and the full inspiration library. No credits, no boosted UGC Deals." until
  // the owner moved the library to PRO — *"limit the inspiration page to pro
  // and max plan no lite, adjust the pricing cards throughout the interface to
  // reflect this"* — which made the second half of the first sentence false.
  //
  // What it names now is what LITE genuinely still HAS after that move, and
  // every claim is a `lite: true` row in PLAN_FEATURES: auto-posting on the API
  // rail and Google Drive batch import. The two absences are unchanged and are
  // still the two the Pro card sells against.
  //
  // ⛔ IT DOES NOT SAY "no inspiration library". Naming a third absence in a
  // tagline sells against the tier instead of for it, and the owner has already
  // ruled twice on that shape (2026-09-02, on the not-included list: *"These
  // are the same features. Why did you list them twice"*, and *"It should not
  // mention not having the ripple agent."*). The absence IS stated, once, where
  // absences belong: the ✗ row in the comparison table.
  lite: "Auto-posting and Google Drive batch import. No credits, no boosted UGC Deals.",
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
  //
  // ⛳ AND NEITHER MAY USE SUPPLIER VOCABULARY (2026-08-15). PRO's read "the
  // credits to run the phone-farm rail" — our word for our own SUPPLY, printed
  // on a card a buyer reads about their own account, one line under
  // `PLAN_RAILS_SUMMARY` (lib/plan-features.ts), which had the same defect and
  // was fixed in the same change. Same rule the boosted-campaign benefit copy
  // states outright (lib/plan/boosted-campaigns.ts): "no internal vocabulary
  // ('partner rail', 'phone farm', 'fulfilment') — those are our words, not the
  // customer's."
  //
  // ⬅️ AND THE OPENING CLAUSE MOVED TOO (2026-08-15, same day, second change).
  // It read "Every feature, plus the credits…", which stopped being a
  // differentiator the moment LITE got every feature as well. What PRO actually
  // adds over LITE is exactly two things, so the tagline names them — in the
  // customer's words, per the rule above.
  // ⬅️ GAINED ITS FIRST CLAUSE 2026-09-03. It read "Boosted UGC Deals, plus the
  // credits for hands-on posting and editing." — true, but written when the
  // inspiration library was on every tier and PRO therefore added nothing
  // there. The library is now the single biggest thing PRO adds over LITE, and
  // a tagline that omits the headline upgrade argues the buyer down a tier.
  //
  // ⛔ STILL NO "research agent". PRO does not have it (owner, 2026-08-31), and
  // the standing rule on this record is that neither tagline may name a feature
  // the tier lacks as its own differentiator.
  pro: "The full inspiration library, boosted UGC Deals, and credits for editing.",
  max: "The API-posting ceiling money can't buy on Pro: 100 a day.",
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
 * has only got STRICTER: as of 2026-08-15 it is a LITE feature, so neither the
 * PRO nor the MAX card may use it as a differentiator over anything. It is simply no longer the third bullet on both — PRO's third
 * bullet is now its credit allotment (a real PRO advantage over LITE, and never
 * previously stated on any card) and MAX's is the non-purchasable one.
 */
export const PLAN_CARD_HIGHLIGHTS: Record<SoldTier, readonly string[]> = {
  lite: [
    campaignLabel(PLAN_LIMITS.lite.campaigns, BOOSTED_CAMPAIGN_CEILING.LITE),
    `${PLAN_LIMITS.lite.postsPerDay} posts / day`,
    // ⬅️ "Manual upload only" (2026-08-15) -> "Inspiration library & research
    // agent" -> "Inspiration library & Drive batch import" (2026-08-31, when
    // the agent narrowed to MAX) -> this (2026-09-03, when the LIBRARY narrowed
    // to PRO: *"limit the inspiration page to pro and max plan no lite"*).
    //
    // Both halves of the previous string have now been taken off LITE by two
    // separate rulings, five weeks apart. What is left is the one thing from
    // that 2026-08-15 unlock the owner has not moved — Drive batch import — so
    // the bullet states it alone rather than padding to two claims.
    //
    // ⛔ This string must never contain the word "credit": LITE is outside the
    // credit system and a test pins that its card names none.
    "Google Drive batch import",
  ],
  pro: [
    campaignLabel(PLAN_LIMITS.pro.campaigns, BOOSTED_CAMPAIGN_CEILING.PRO),
    `${PLAN_LIMITS.pro.postsPerDay} API posts / day, no credits`,
    `${MONTHLY_CREDIT_ALLOTMENT.PRO} credits / month`,
  ],
  max: [
    `${PLAN_LIMITS.max.postsPerDay} API posts / day, no credits`,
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
 * ⬅️ 2026-08-15: this paragraph used to say LITE "deliberately does NOT list
 * view refreshes (its cap is 0) or any Pro-gated feature". Both clauses are
 * gone. LITE's refresh cap is a real number and the software features moved to
 * `SOFTWARE_FEATURE_PLANS`, so its bullets now list them. What LITE still does
 * NOT get — boosted campaigns and credits — is in
 * {@link PLAN_LANDING_NOT_INCLUDED_LITE}.
 *
 * ⬅️ 2026-08-31: ONE of those software bullets came back off, on LITE AND on
 * PRO. The research agent is MAX-only now (owner: *"allow the new pro plan to
 * have the inspiration page but don't allow them to have the ripple agent"*),
 * enforced by `requireResearchAgentUser()` on the three Ask routes.
 *
 * ⬅️ 2026-09-03: A SECOND ONE CAME OFF, ON LITE ONLY. The inspiration library
 * is PRO+ now (owner: *"limit the inspiration page to pro and max plan no lite,
 * adjust the pricing cards throughout the interface to reflect this"*),
 * enforced by `requireInspirationUser()` on every `/api/inspiration/*` route.
 * PRO KEEPS ITS BULLET, which is the point: `tierDeltaBulletIndexes` sees the
 * row on Pro and not on Lite and prints it under Pro's "Everything in Lite,
 * plus:" heading. The two rulings are separate and both live — PRO has the
 * library and not the agent.
 *
 * Drive batch import, AI Video Feedback and view refreshes did not move in
 * either pass, and the corner help bot plus /support are on every plan.
 */
export const PLAN_LANDING_INCLUDED: Record<SoldTier, readonly string[]> = {
  // ⬅️ REBUILT 2026-08-15. LITE's list used to be four bullets that stopped at
  // "Manual video upload", because everything else was Pro-gated. Five of those
  // gates moved to `SOFTWARE_FEATURE_PLANS` in the same commit, so the bullets
  // follow. Every entry below is checked against a `lite: true` (or a real
  // number) row in PLAN_FEATURES — that agreement is what
  // lib/__tests__/lite-matrix-matches-gates.test.ts pins.
  lite: [
    `${PLAN_LIMITS.lite.postsPerDay} video uploads per day`,
    // ⛳ A REAL NUMBER SINCE 2026-09-02 (owner: *"for the light plan, limited
    // to three"*), where it read "Unlimited UGC deals" before. No ", boosted or
    // normal" suffix: LITE's boosted ceiling is 0, so the phrase would offer a
    // rail this tier cannot buy at any price.
    campaignLabel(PLAN_LIMITS.lite.campaigns, BOOSTED_CAMPAIGN_CEILING.LITE),
    // Kept short deliberately: at the landing card's column width the longer
    // "Schedule & auto-post to …" phrasing wrapped to THREE lines, which left
    // its vertically-centred check mark floating beside the middle line and
    // made the Lite card's bullet list read as ragged next to Pro's one-liners.
    "Auto-post to Instagram, TikTok, YouTube & Facebook",
    `${PLAN_LIMITS.lite.refreshesPerDay} view refresh per day`,
    "Google Drive batch import",
    // ⛔ NO "Video inspiration scraper" HERE (removed 2026-09-03). Owner:
    // *"limit the inspiration page to pro and max plan no lite, adjust the
    // pricing cards throughout the interface to reflect this"*. The gate is
    // `requireInspirationUser()` on every `/api/inspiration/*` route, so the
    // bullet would promise a 403 — and because PRO still carries it,
    // `tierDeltaBulletIndexes` now promotes it into the Pro card's "Everything
    // in Lite, plus:" delta, which is exactly the move the owner asked for.
    //
    // ⛔ NO "AI research agent" EITHER (removed 2026-08-31, separate ruling).
    // *"allow the new pro plan to have the inspiration page but don't allow
    // them to have the ripple agent"*; LITE moved with PRO, and PRO still does
    // not have it, so it is not on the Pro card either.
    //
    // Both absences are stated by the comparison table, NOT by
    // PLAN_LANDING_NOT_INCLUDED_LITE — see that array's docblock for why that
    // footer stays at two entries.
  ],
  // ⚠️ PRO's and MAX's FEATURE bullets are now identical EXCEPT the research
  // agent, which is MAX-only since 2026-08-31 (see the ⛔ note on PRO below), and the ONLY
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
    // ⛳⛳ THESE TWO BULLETS ARE ADJACENT ON PURPOSE (2026-09-02) AND MUST STAY
    // THAT WAY. Owner, reading the Pro card: *"it says 'unlimited UGC deals'
    // and then it says 'three UGC deals'. Make sure to put these next to each
    // other"*. They were four bullets apart, so a reader met the total and the
    // boosted allowance as two unrelated claims and read them as a
    // contradiction. Side by side they read as what they are: ONE counter and
    // the slice of it that may be boosted.
    campaignLabel(PLAN_LIMITS.pro.campaigns, BOOSTED_CAMPAIGN_CEILING.PRO),
    // Owner, 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. BOTH numbers, both DERIVED, so the card cannot drift
    // from what the server entitles or from what it will still sell.
    //
    // ⛔ "of the {N}" IS THE SUBSET STATEMENT and it is the whole point of the
    // pairing: 3 of the 5, never 5 + 3. `PLAN_LIMITS.pro.campaigns` is the same
    // number the bullet above prints and the same one `canCreateCampaign`
    // enforces, so the card cannot promise a total the server will not allow.
    `${INCLUDED_BOOSTED_CAMPAIGNS.PRO} boosted UGC Deal included, up to ${BOOSTED_CAMPAIGN_CEILING.PRO} of the ${PLAN_LIMITS.pro.campaigns} may be boosted`,
    `${PLAN_LIMITS.pro.refreshesPerDay} view refreshes per day`,
    `${MONTHLY_CREDIT_ALLOTMENT.PRO} credits a month for premium posting & editing`,
    "Google Drive batch import",
    "Video inspiration scraper",
    // ⛔ NO "AI research agent" HERE (removed 2026-08-31) — same owner ruling
    // and same gate as LITE above. PRO keeps the whole inspiration library.
    // ⬅️ 2026-09-04: editing was only IMPLIED by the credits line above.
    // Owner: *"Editing is only included in the Pro and Max plans"* — so the
    // capability is a bullet of its own. Word-for-word on both tiers, so the
    // Max card inherits it under "Everything in Pro, plus:" (tierDeltaBulletIndexes).
    "Video editing done for you (auto-editing and editor requests)",
  ],
  // ⬅️ MAX'S LIST IS A STRICT SUPERSET OF PRO'S (2026-08-08). Every PRO bullet
  // appears here, which is what the parity ratchet now asserts — nothing was
  // moved OFF the Pro card to make this one look better. What is new is the
  // last entry: the MAX-only, non-purchasable benefits, DERIVED from
  // lib/plan/max-benefits.ts so a bullet cannot exist without a server-side
  // enforcement point recorded beside it.
  max: [
    `${PLAN_LIMITS.max.postsPerDay} API posts per day, credit-free`,
    // ⛳⛳ ADJACENT, LIKE PRO'S (2026-09-02) — see the note on the PRO list. MAX's
    // TOTAL is unchanged and genuinely unlimited; only the ORDER moved, so a
    // reader meets the total and its boosted slice as one idea.
    campaignLabel(PLAN_LIMITS.max.campaigns, BOOSTED_CAMPAIGN_CEILING.MAX),
    // ⛳ MAX'S TWO NUMBERS ARE DIFFERENT NUMBERS. Owner, 2026-08-31: *"3
    // boosted ugc deals are included in the subscription, and the user can
    // spend credits to do new ones for unlimited amount after that theres no
    // cap of how many they can pay for"*. So the INCLUSION is a plain 3 and
    // the CEILING is unbounded — the bullet must say both halves or it reads
    // as either "only 3" or "all free", and both are wrong.
    //
    // ⛔ NO `${BOOSTED_CAMPAIGN_CEILING.MAX}` HERE — that one IS `Infinity`
    // and a template literal would print the word on the pricing card. The
    // ceiling is stated in words ("no cap") instead.
  // ⬅️ THE OVERAGE PRICE LEFT THIS LINE (2026-09-02). Owner, reading his own
  // rule off the Max card: *"what does this mean, theres 3 boosted campaigns
  // included what do you mean 30 credits each"* → *"remove the credit cost of
  // a cmapaign in the benefit"*.
  //
  // ⚠️ THE LINE WAS NEVER WRONG — 3 free, extras at 30 credits a month each,
  // unlimited, is exactly the rule. "each" was the ambiguity: it reads as
  // though the three INCLUDED ones cost 30 credits each. The author of the
  // rule misread it, so a stranger has no chance.
  //
  // ⛔ THE PRICE IS NOT DELETED FROM THE PRODUCT. It is still stated where a
  // creator actually buys one — components/campaigns/BoostCampaignPanel.tsx
  // and BoostedDealCostSummary.tsx — and in the /pricing comparison table
  // (`boostedCampaignsCell`, lib/plan-features.ts), which exists to state
  // exact terms side by side. A feature checklist is not a rate card.
  //
  // ⚠️ "NO CAP" SURVIVES IN WORDS, because unlimited-vs-capped is the real
  // difference between MAX and PRO and losing it would flatten the two tiers.
  // It is "add as many more as you want" now, which says the same thing
  // without implying the extras are free.
  //
  // ⚠️ AND IT SAYS "UGC Deal" NOW. It said "campaign" for the whole of its
  // life; see the report on why
  // __tests__/no-user-facing-campaign-copy.guard.test.ts never saw it.
    `${INCLUDED_BOOSTED_CAMPAIGNS.MAX} boosted UGC Deals included, add as many more as you want`,
    `${PLAN_LIMITS.max.refreshesPerDay} view refreshes per day`,
    `${MONTHLY_CREDIT_ALLOTMENT.MAX} credits a month for premium posting & editing`,
    "Google Drive batch import",
    "Video inspiration scraper",
    // ⬇️ MAX IS THE ONLY TIER THAT STILL SAYS THIS (2026-08-31).
    "AI research agent",
    // ⬅️ WAS `.slice(2)`. The registry gained a `research-agent` entry at index
    // 1 on 2026-08-31, so the skip moved 2 → 3: it drops
    // `api-post-headroom`, `research-agent` and `view-refresh-headroom`, all
    // three of which this card already states in its own words above (the two
    // posts/refresh NUMBERS, and the "AI research agent" line). Everything
    // after them is a MAX-only benefit with no other bullet.
    ...MAX_ONLY_BENEFIT_LABELS.slice(3),
    // ⬅️ 2026-09-04: editing was only IMPLIED by the credits line above.
    // Owner: *"Editing is only included in the Pro and Max plans"* — so the
    // capability is a bullet of its own. Word-for-word on both tiers, so the
    // Max card inherits it under "Everything in Pro, plus:" (tierDeltaBulletIndexes).
    "Video editing done for you (auto-editing and editor requests)",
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
 * ⬅️ EMPTIED OF SOFTWARE AND REFILLED WITH THE TWO REAL EXCLUSIONS
 * (2026-08-15). Three of the four previous entries — daily view refreshes,
 * Drive batch import and the inspiration scraper — were INCLUDED on LITE
 * (owner: "give LITE everything except boosted"), and a "not included" footer
 * listing features the tier ships with is the worst kind of lie a pricing page
 * can tell: it argues the customer out of the product.
 *
 * ⛔ THE INSPIRATION SCRAPER IS GENUINELY ABSENT AGAIN SINCE 2026-09-03 (owner:
 * *"limit the inspiration page to pro and max plan no lite"*) AND STILL DOES
 * NOT COME BACK HERE. Unlike the 2026-08-15 case this would not be a lie — but
 * the array's whole rule, set by the owner on 2026-09-02, is that an absence is
 * stated ONCE, in the comparison table, and that a footer of absences on the
 * cheapest card sells against the tier. The library's ✗ is already on that
 * table (`PLAN_FEATURES`, "Video inspiration scraper"), and it is the reason
 * PRO's card gained the bullet, which is where a buyer should meet it.
 *
 * ⚠️ AND ADDING A THIRD ENTRY IS NOT A ONE-LINE EDIT. `planNotIncludedLite`
 * (lib/i18n/en/landing/pricing.ts) reads exactly two keys, and each new entry
 * needs `plan.notIncludedLite.N` in five locales. That is a cost worth paying
 * for a decision, and not one worth paying against the owner's stated rule.
 *
 * ⛔ THE FOURTH ONE CAME BACK OFF LITE ON 2026-08-31 AND STILL DOES NOT BELONG
 * HERE. The research agent is MAX-only now (owner: *"allow the new pro plan to
 * have the inspiration page but don't allow them to have the ripple agent"*),
 * so it is genuinely absent from LITE — but this array stays at its two
 * entries. A test forbids the phrase "research agent" appearing in it, and the
 * comparison table (PLAN_FEATURES) already states the absence once. Saying it
 * twice, in the footer of the cheapest card, sells the absence rather than the
 * tier. It is also NOT the reason to upgrade to PRO, which does not have it
 * either.
 *
 * ⬅️ REWRITTEN 2026-09-02, BECAUSE THE TWO ENTRIES READ AS ONE. Owner,
 * looking at the Lite card: *"These are the same features. Why did you list
 * them twice as not having it in the Lite plan?"* They were not literally the
 * same — one was the partner rail, one was the currency — but a reader cannot
 * tell "Boosted campaigns" from "Credits for editing & premium posting" when
 * both mean "the paid, hands-on half of the product". Two rows a reader cannot
 * separate is a list that has failed at its job, whatever the code says.
 *
 * ⛳ SO THE SPLIT IS NOW BY CAPABILITY, NOT BY MECHANISM, and it is the split
 * the owner named himself: *"It should mention how it's not having the
 * editors, like auto editing."*
 *   · VIDEO EDITING — auto-editing and editor requests. Real and concrete, and
 *     the thing he actually misses. It used to be spelled "credits", which is
 *     the internal mechanism (4 credits per edit, lib/credits/plans.ts) and
 *     means nothing to somebody who has never bought one.
 *   · BOOSTED UGC DEALS — a person warms the accounts up and posts by hand.
 *     LITE has no premium rail at all (lib/plan/publish-routing.ts).
 *
 * ⚠️ "PREMIUM POSTING" IS NOT LOST, it moved into row two where it belongs:
 * premium posting IS the real-device rail, so naming it beside editing was
 * half of why the two rows blurred together.
 *
 * ⛔ STILL NO RESEARCH AGENT, and this is the one unchanged decision here.
 * It is MAX-only (owner: *"allow the new pro plan to have the inspiration page
 * but don't allow them to have the ripple agent"*), so it IS absent from LITE
 * — but the comparison table (PLAN_FEATURES) states that once already, and
 * PRO does not have it either, so it is not a reason to upgrade. Owner,
 * 2026-09-02: *"It should not mention not having the ripple agent."* A test
 * forbids the phrase appearing in this array.
 *
 * ⛔ AND STILL NO GOOGLE DRIVE IMPORT. He also asked for that one, and it
 * would make the card FALSE: "Google Drive batch import" is in
 * `PLAN_LANDING_INCLUDED.lite` because LITE genuinely has it. Removing it from
 * LITE is an entitlement change affecting existing subscribers, not a copy
 * edit. Held pending his answer; do not soften the included bullet either.
 *
 * Both are stated as the CAPABILITY the buyer misses, not as an internal
 * mechanism, because "you have no credit balance" means nothing to someone who
 * has never bought a credit.
 */
export const PLAN_LANDING_NOT_INCLUDED_LITE = [
  "Video editing (auto-editing and editor requests)",
  "Boosted UGC Deals (warmed up and posted for you)",
  // ⬅️ 2026-09-03: a third absence, and it is a capability the buyer misses.
  // The library moved to PRO on 2026-09-03 (*"limit the inspiration page to
  // pro and max plan no lite"*), and the owner then asked every card to state
  // "what each plan does not include". The agent line stays out (see above).
  "Video inspiration library",
] as const;

/**
 * What PRO does not include — the two MAX-only rows of PLAN_FEATURES. Owner,
 * 2026-09-03: *"on the screen should be where all the benefits and stuff are
 * on each plan and then what each plan does not include."* MAX has no list.
 */
export const PLAN_LANDING_NOT_INCLUDED_PRO = [
  "AI research agent",
] as const;

/**
 * ═══ THE LANDING PLAN CARDS' LISTS (2026-09-04) ════════════════════════════
 *
 * Owner, on the cards as they stood: *"For these pricing cards make them
 * simpler and wider as well. Bro, there's just so much reiteration of
 * everything. There are so many fucking words. It's so wordy. No one wants to
 * read all this."* — and on the price: *"instead of framing it as charging per
 * UGC video, just use the actual price because if they filled out the form
 * they can see the potential earnings they have."*
 *
 * So a card is: the name, the monthly price, at most FIVE short noun lines,
 * and for Lite and Pro the two things the tier above adds. No sentences, no
 * "Everything in Lite, plus:", nothing the reveal's breakdown already said
 * (minutes saved, hours back, what each plan saves).
 *
 * ⚠️ EVERY NUMBER IS DERIVED. `PLAN_LIMITS`, `MONTHLY_CREDIT_ALLOTMENT` and
 * `INCLUDED_BOOSTED_CAMPAIGNS` are the same records the ledger and the
 * publisher enforce, so a card cannot advertise a cap the app does not keep.
 *
 * ⚠️ `PLAN_LANDING_INCLUDED` above STAYS as the long-form record: the visual
 * harnesses (e2e/visual/harness-components) and lib/__tests__ read it, and
 * `lib/i18n/en/landing/pricing.ts` no longer mirrors it. The landing cards
 * render THIS, through `planLines` / `planNotLines` in that catalogue.
 *
 * "Not included" is the OWNER'S two per tier (*"Lite: video editing, boosted
 * deals"*; Pro: what Max adds — the research agent, see
 * `PLAN_LANDING_NOT_INCLUDED_PRO`). Max lacks nothing and prints no list.
 */
export const PLAN_CARD_LINES: Readonly<
  Record<SoldTier, { get: readonly string[]; not: readonly string[] }>
> = {
  lite: {
    get: [
      `${PLAN_LIMITS.lite.postsPerDay} uploads a day`,
      `${PLAN_LIMITS.lite.campaigns} UGC deals`,
      "Instagram, TikTok, YouTube, Facebook",
      `${PLAN_LIMITS.lite.refreshesPerDay} view refresh a day`,
      "Google Drive batch import",
    ],
    not: ["Video editing", "Boosted phone posting"],
  },
  pro: {
    get: [
      `${PLAN_LIMITS.pro.postsPerDay} API posts a day`,
      // The ONE row on the card that says "boosted": the info icon sits here.
      `${PLAN_LIMITS.pro.campaigns} UGC deals, ${INCLUDED_BOOSTED_CAMPAIGNS.PRO} Boosted phone post included`,
      "Video editing done for you",
      `${MONTHLY_CREDIT_ALLOTMENT.PRO} credits a month`,
      "Inspiration library",
    ],
    not: ["AI research agent"],
  },
  max: {
    get: [
      `${PLAN_LIMITS.max.postsPerDay} API posts a day`,
      // MAX's total is genuinely unlimited (PLAN_LIMITS.max.campaigns is
      // Infinity) and is said in a word, never interpolated.
      `Unlimited UGC deals, ${INCLUDED_BOOSTED_CAMPAIGNS.MAX} Boosted phone posts`,
      "Video editing done for you",
      `${MONTHLY_CREDIT_ALLOTMENT.MAX} credits a month`,
      "AI research agent",
    ],
    not: [],
  },
};

/** The one phone-posting row on each short plan card, by shared source index. */
export function phonePostingLineIndex(
  plan: SoldTier,
  section: "get" | "not",
): number {
  return PLAN_CARD_LINES[plan][section].findIndex((line) =>
    /phone post/i.test(line),
  );
}

/**
 * WHICH "What you get" ROW CARRIES THE CREDITS `i`, PER TIER. `-1` on a tier
 * that has no credits row at all.
 *
 * Owner, 2026-09-04: *"next to the credits have an i that breaks down how many
 * videos those credits will get you"*. The first build put that icon on the
 * reveal's comparison table only, so the PLAN CARDS — the surface a visitor
 * actually buys from — still showed a bare "90 credits a month".
 *
 * ⚠️ IT MATCHES THE ENGLISH SOURCE ROW, NOT THE RENDERED ONE. The boosted `i`
 * beside it tests the TRANSLATED text (`/boosted/i`), which quietly finds
 * nothing in Hindi, Indonesian, Tagalog or Urdu. `PLAN_CARD_LINES` is the
 * English source of the same list in the same order, so an index taken from it
 * lands on the right row in all five locales.
 *
 * ⛔ LITE IS `-1` BY CONSTRUCTION, not by a special case: that tier is outside
 * the credit system entirely (lib/credits/plans.ts) and its rows say nothing
 * about credits, so `findIndex` returns -1 on its own.
 */
export function creditsLineIndex(plan: SoldTier): number {
  return PLAN_CARD_LINES[plan].get.findIndex((line) => /credits/i.test(line));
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
