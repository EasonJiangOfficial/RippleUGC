/**
 * SERVER-ONLY revenue helper — split out of lib/pricing-display.ts (PR #898 N6).
 *
 * `monthlyRevenueForSubscription` needs the Stripe price-id map (`PLANS` from
 * lib/stripe.ts), and lib/stripe.ts imports the `stripe` SDK + instantiates a
 * client at module load. Keeping this function in pricing-display.ts pulled that
 * whole SDK into every CLIENT bundle that imports the display helpers
 * (app/page.tsx, app/pricing/*, components/*). This function is used ONLY
 * server-side (app/api/admin/route.ts, lib/admin/costs-per-user.ts), so moving it
 * here — and dropping the `./stripe` import from pricing-display — keeps the
 * Stripe SDK out of client bundles while the pure display helpers stay shared.
 *
 * Do NOT import this module from any client component — it transitively loads the
 * Stripe SDK. Import the display-only constants/helpers from lib/pricing-display
 * instead.
 */
import {
  V2_LIST_PRICING_LIVE_AT,
  isLegacySubscriber,
  legacyMonthlyPriceDollars,
} from "./pricing-legacy";
import { MONTHS_PER_YEAR, PRICING } from "./pricing-display";
import { PLANS } from "./stripe";

/**
 * WHERE a monthly-revenue figure came from — so no surface can render a GUESS
 * with the same authority as a known amount.
 *
 *   - "recorded-amount": `User.stripePriceAmountCents` — the amount Stripe
 *     actually bills, copied off the subscription's price. EXACT, and the only
 *     answer that survives a price rotation.
 *   - "list-price": the subscription sits on one of the SIX CURRENT price ids,
 *     so the tier's list price is the amount by construction. EXACT.
 *   - "legacy-price": a PRE-V2 subscriber, priced at the owner-set LEGACY plan
 *     price (lib/pricing-legacy.ts). A KNOWN policy figure, not a guess — but
 *     a cohort default rather than a per-row measurement, so a recorded amount
 *     still beats it.
 *   - "list-price-estimate": we do NOT know. The row has no recorded amount,
 *     its price id is absent or RETIRED, and it is not in the legacy cohort, so
 *     all we can offer is the tier's current list price.
 *   - "none": no revenue basis at all ($0 tiers).
 */
export type RevenueBasis =
  | "recorded-amount"
  | "list-price"
  | "legacy-price"
  | "list-price-estimate"
  | "none";

export interface MonthlyRevenueDetail {
  /** Monthly-equivalent revenue in whole/decimal DOLLARS. */
  amount: number;
  basis: RevenueBasis;
}

/** Everything a revenue figure can be derived from. The amount fields are
 *  optional so existing 2-field call sites keep compiling unchanged. */
export interface RevenueSubscriptionInput {
  plan: string;
  stripePriceId: string | null;
  /** Real billed amount in the smallest currency unit. Null = UNKNOWN, not 0. */
  stripePriceAmountCents?: number | null;
  /** "month" | "year" — interval of `stripePriceAmountCents`. */
  stripePriceInterval?: string | null;
  /**
   * When this account's billing relationship began (`User.createdAt` at every
   * call site — there is no subscription-start column). Used ONLY to decide
   * whether a row predates the V2 price cutover, and ONLY once the exact
   * sources are exhausted. See `isLegacySubscriber`.
   */
  subscriberSince?: Date | null;
}

/**
 * The list price a CURRENT Stripe price id maps to, or null when the id is
 * absent/retired/unrecognised.
 *
 * Extracted from the body of `monthlyRevenueDetail` because the answer is now
 * needed at TWO different precedence positions — see the gate in step 2.
 */
function listPriceForCurrentPriceId(
  priceId: string | null,
): MonthlyRevenueDetail | null {
  switch (priceId) {
    case PLANS.PRO.monthlyPriceId:
      return { amount: PRICING.pro.monthly, basis: "list-price" };
    case PLANS.PRO.yearlyPriceId:
      return { amount: PRICING.pro.yearlyMonthly, basis: "list-price" };
    case PLANS.MAX.monthlyPriceId:
      return { amount: PRICING.max.monthly, basis: "list-price" };
    case PLANS.MAX.yearlyPriceId:
      return { amount: PRICING.max.yearlyMonthly, basis: "list-price" };
    case PLANS.LITE.monthlyPriceId:
      return { amount: PRICING.lite.monthly, basis: "list-price" };
    case PLANS.LITE.yearlyPriceId:
      return { amount: PRICING.lite.yearlyMonthly, basis: "list-price" };
    default:
      return null;
  }
}

/** Tier list price for a plan, or null when the tier books no revenue. */
function listPriceForPlan(plan: string): number | null {
  if (plan === "PRO") return PRICING.pro.monthly;
  if (plan === "MAX") return PRICING.max.monthly;
  if (plan === "LITE") return PRICING.lite.monthly;
  return null;
}

/**
 * Monthly-equivalent dollars for a RECORDED Stripe amount. A yearly price is
 * spread over 12 months and rounded to CENTS, exactly as `annualise` does for
 * the list prices — so a recorded $3,490/yr and the MAX yearly list price both
 * report $290.83 rather than differing in the last cent.
 *
 * Returns null when the pair is unusable (not recorded, negative, or an
 * interval we do not model) so the caller falls through to a LABELLED estimate
 * instead of silently booking a wrong number.
 */
function monthlyFromRecordedAmount(
  cents: number | null | undefined,
  interval: string | null | undefined,
): number | null {
  // `== null` catches null AND undefined but NOT 0 — a genuinely recorded $0
  // (a 100%-off comped subscription) is real information and must be kept.
  if (cents == null || !Number.isFinite(cents) || cents < 0) return null;
  const normalized = (interval ?? "month").toLowerCase();
  if (normalized === "month") return cents / 100;
  if (normalized === "year") return Math.round(cents / MONTHS_PER_YEAR) / 100;
  // Unmodelled interval (week/day, or a custom `interval_count`): refuse to
  // guess. Better a visible estimate than a confident wrong division.
  return null;
}

/**
 * Real monthly revenue a user's current subscription represents, WITH the
 * provenance of that figure.
 *
 * Preference order — most authoritative first:
 *   1. the amount Stripe actually bills (`stripePriceAmountCents`),
 *   2. the tier list price when the price id is one of the SIX CURRENT ids
 *      AND those list prices are LIVE in Stripe (see the gate in the body),
 *   3. the LEGACY plan price for a pre-V2 subscriber (lib/pricing-legacy.ts),
 *   4. the tier list price for a current price id the legacy rule skipped,
 *   5. the tier list price as a flagged ESTIMATE — LAST RESORT.
 *
 * $0 for FREE/ADMIN (operator-granted, never self-serve billed).
 *
 * ⚠️ THE DEFECT THIS SPLIT EXISTS TO END (admin cost/revenue, 2026-08).
 * This function used to be a bare switch over the six current price ids with a
 * `default:` that returned the tier's CURRENT list price. Every grandfathered
 * subscriber lands in that default — spec P4 ("No migration of existing users")
 * deliberately leaves them renewing on RETIRED price ids, which the switch does
 * not match. An early-bird MAX subscriber paying $49/mo was therefore reported
 * as $349/mo, on both the per-user cost table and the platform MRR total, with
 * the per-user margin computed off that inflated figure.
 *
 * The fallback is KEPT (there is nothing better to show, and a blank cell is
 * useless to an admin) but it is no longer ANONYMOUS: callers get
 * "list-price-estimate" and must render it as an estimate.
 *
 * ⚠️ THE SECOND HALF OF THE FIX (owner, 2026-08-08). Labelling the guess was
 * necessary but not sufficient: the V2 list prices this function falls back to
 * ARE NOT LIVE. Production still sells the pre-V2 Pro/Max plans, so EVERY
 * paying Pro/Max row today is a legacy subscriber and the list-price fallback
 * was wrong for all of them — and unrecoverable for the 110 MAX rows that have
 * no subscription object for a Stripe backfill to read. Step 3 therefore prices
 * that cohort at the owner-set LEGACY price. This is NOT "hardcoding a
 * historical price here": the amount lives in lib/pricing-legacy.ts as a dated,
 * versioned table, the cohort rule is explicit and expires at V2 launch, and a
 * recorded real amount still WINS over it.
 */
export function monthlyRevenueDetail(
  user: RevenueSubscriptionInput,
): MonthlyRevenueDetail {
  // 1. What Stripe actually bills. Beats every list price, including for a
  //    subscriber who IS on a current price id (a coupon/legacy amount wins).
  const recorded = monthlyFromRecordedAmount(
    user.stripePriceAmountCents,
    user.stripePriceInterval,
  );
  if (recorded !== null) return { amount: recorded, basis: "recorded-amount" };
  // An amount IS recorded but we cannot turn it into a monthly figure (an
  // interval we do not model, or a corrupt value). That is CONTRADICTORY
  // evidence, not absence of evidence: the row demonstrably is not on a plain
  // legacy monthly price, so it must NOT collect the confident legacy answer
  // below. It falls through to the LABELLED estimate instead.
  const hasUnusableRecordedAmount = user.stripePriceAmountCents != null;

  // A CURRENT price id resolved to its list price — computed here, CONSUMED IN
  // TWO PLACES below, because whether it outranks the legacy price depends on
  // whether the list prices are live (see step 2).
  const currentIdMatch = listPriceForCurrentPriceId(user.stripePriceId);

  // 2. A CURRENT price id — the list price is the billed amount BY
  //    CONSTRUCTION, but ONLY once those list prices actually exist in Stripe.
  //
  //    ⚠️ THIS GATE IS THE SUBTLE HALF OF THE OWNER'S REPORT. `PLANS.*` are
  //    read from env, and today `STRIPE_PRICE_MAX_MONTHLY` still points at the
  //    PRE-V2 Stripe price (production has 18 MAX rows on that very id and 7 on
  //    the yearly one). Matching it proves which TIER the subscription is on —
  //    it does NOT prove the customer pays the V2 amount, because the Stripe
  //    price behind the id has not been re-priced. Trusting the match here is
  //    what reported those rows at $349. Once V2 pricing is genuinely live
  //    (V2_LIST_PRICING_LIVE_AT set, new ids in env) the match IS exact again,
  //    and it correctly outranks the legacy cohort default from that moment on.
  if (V2_LIST_PRICING_LIVE_AT !== null && currentIdMatch) return currentIdMatch;

  // 3. A LEGACY (pre-V2) subscriber. We KNOW what the pre-V2 plans cost, and
  //    until V2 pricing goes live that is what every Pro/Max row in production
  //    is paying — whichever price id it happens to carry. A known policy
  //    figure, not a guess, so it reports as "legacy-price" rather than as an
  //    estimate. Deliberately BELOW the recorded amount: a real billed figure
  //    always beats a cohort default.
  if (
    !hasUnusableRecordedAmount &&
    isLegacySubscriber(
      { plan: user.plan, subscriberSince: user.subscriberSince },
      // Passed EXPLICITLY rather than left to the default parameter so this
      // module has exactly ONE reading of "is V2 pricing live" — the same
      // binding the step-2 gate uses. Two independent readings could disagree.
      V2_LIST_PRICING_LIVE_AT,
    )
  ) {
    const legacy = legacyMonthlyPriceDollars(user.plan);
    if (legacy !== null) return { amount: legacy, basis: "legacy-price" };
  }

  // 4. A current price id on a row the legacy rule does not cover — a LITE
  //    subscriber (the tier shipped WITH V2, so its price id and its list price
  //    were created together and agree), or a Pro/Max row excluded above by an
  //    unusable recorded amount.
  if (currentIdMatch) return currentIdMatch;

  // 5. Unknown: no recorded amount, a missing or RETIRED price id, and not in
  //    the legacy cohort (a post-V2-launch row whose webhook never landed).
  //    Show the tier's list price but SAY it is an estimate.
  const listPrice = listPriceForPlan(user.plan);
  if (listPrice === null) return { amount: 0, basis: "none" };
  return { amount: listPrice, basis: "list-price-estimate" };
}

/**
 * Monthly revenue in dollars, provenance discarded.
 *
 * Kept as the compatibility shim for callers that only sum money (the Stats-tab
 * MRR reduce). Any surface that DISPLAYS a per-user figure should call
 * {@link monthlyRevenueDetail} instead and render the basis — otherwise a
 * grandfathered subscriber's list-price estimate reads as a fact.
 *
 * Single source of truth — originally lived in app/api/admin/route.ts (the
 * Stats-tab leaderboard), then lib/pricing-display.ts; moved here so the
 * Stripe-price dependency stays server-only (see the module header).
 */
export function monthlyRevenueForSubscription(
  user: RevenueSubscriptionInput,
): number {
  return monthlyRevenueDetail(user).amount;
}
