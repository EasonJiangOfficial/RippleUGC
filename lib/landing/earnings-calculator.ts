/**
 * LANDING EARNINGS CALCULATOR — the arithmetic, client-safe.
 *
 * ═══ WHY THIS FILE EXISTS INSTEAD OF `import { computeCpmPay }` ════════════
 * lib/pay-cpm.ts IS the earnings engine and stays the single source of truth
 * for money that is actually PAID. It cannot be imported here: it does its
 * arithmetic in `Prisma.Decimal`, so importing it pulls `@prisma/client` into
 * the CLIENT bundle of a marketing page — the exact regression
 * lib/pricing-display.ts's header records (`monthlyRevenueForSubscription` was
 * moved OUT of that file for this reason, PR #898 N6), and the reason
 * lib/brand/cpm.ts is stamped "CLIENT-SAFE: no prisma, no server barrel, no
 * Decimal".
 *
 * So this module re-implements ONE case of that engine in exact integer
 * arithmetic — and lib/landing/__tests__/earnings-calculator-parity.test.ts
 * runs BOTH implementations over a shared table (including the half-cent
 * boundary and absurd view counts) and asserts they agree to the cent. The
 * parity test, not this docblock, is what stops the two from drifting. If you
 * change the semantics here, that test goes red.
 *
 * The vocabulary is lib/pay-cpm.ts's, deliberately unchanged: `ratePerUnit`,
 * `viewUnit`, "per mille", "whole cents". Nothing is re-derived or renamed.
 *
 * ═══ THE ONE CASE MODELLED, AND WHY ONLY THAT ONE ══════════════════════════
 * A real RippleUGC deal (prisma/schema.prisma → Campaign) may carry `cpmRate`,
 * `cpmViewUnit`, `cpmCapViews`, `cpmMinViews`, `cpmTiers`, `cpmMode`,
 * `tierEvaluationMode`, `paymentPerVideo`, `basePayMinViews` and `viewBonuses`.
 * This calculator models the FLAT CPM LANE ONLY:
 *
 *     ratePerUnit = the rate the visitor sets, viewUnit = 1000,
 *     capViews = none, minViews = none, tiers = none.
 *
 * Every one of the omitted terms is a per-campaign deal term we cannot know
 * from a marketing page, and — this is the point — every one of them can only
 * move the number in a direction this calculator does NOT flatter:
 *
 *   · `cpmCapViews`  stops the flat rate above the cap        → pays LESS
 *   · `cpmMinViews`  is a floor before CPM starts counting    → pays LESS
 *   · `basePayMinViews` gates base pay behind a view minimum  → pays LESS
 *   · `paymentPerVideo` / `viewBonuses` ride ON TOP (cpmMode  → pays MORE
 *      ADD) or take the better lane (cpmMode REPLACE, a max())
 *   · `cpmTiers`     pay ABOVE the cap on a marginal walk     → pays MORE
 *
 * i.e. the modelled shape is NOT a best case dressed as a typical one. It is
 * the plainest shape the engine supports, and {@link EARNINGS_DISCLOSURES}
 * says so on the page, in the visitor's words, next to the number.
 *
 * ═══ WHAT IS GROUNDED, AND IN WHAT ═════════════════════════════════════════
 * Nothing here is a marketing figure. Each constant names its source:
 *
 *   {@link CPM_VIEW_UNIT}      = 1000. `Campaign.cpmViewUnit @default(1000)`
 *                                in prisma/schema.prisma, and `DEFAULT_VIEW_UNIT`
 *                                in lib/pay-cpm.ts. "Per 1,000 views" is the
 *                                product's own unit, not a convention borrowed
 *                                from the ad industry.
 *   {@link DEFAULT_CPM_RATE}   = 1.00. The placeholder the CPM-rate box shows a
 *                                brand in components/campaigns/PayStructureForm.tsx
 *                                ( `placeholder="1.00"`, aria-label "CPM rate" ).
 *                                It is the only CPM rate this product puts in
 *                                front of a human anywhere in the codebase.
 *   {@link MONTHS_PER_YEAR}    re-exported from lib/pricing-display.ts.
 *
 * ⚠️ THE $2 IN lib/pay-cpm.ts IS NOT AVAILABLE AS A DEFAULT. That module's
 * docblock uses "$2 per 1,000 views" throughout as a WORKED EXAMPLE for its
 * piecewise semantics — it is prose chosen to make tier arithmetic legible, not
 * a rate anyone decided to pay. Promoting it to this file's default would
 * DOUBLE every headline on the landing page on the authority of a comment,
 * which is precisely the failure `EARNINGS_ASSUMPTIONS` in lib/pricing-display.ts
 * documents ("each paying ~$40" beside a constant of 20). The form placeholder
 * is the conservative choice AND the sourced one; that is why it wins.
 *
 * ⚠️ THERE IS NO PRODUCT-WIDE CPM RATE, AND THIS FILE MUST NOT INVENT ONE.
 * `Campaign.cpmRate` is nullable with no schema default: every campaign sets its
 * own. {@link DEFAULT_CPM_RATE} is therefore a STARTING POSITION for a control
 * the visitor moves, never a claim about what campaigns pay, and the UI is
 * required to say so (see {@link EARNINGS_DISCLOSURES.rate}).
 */
import { MONTHS_PER_YEAR } from "@/lib/pricing-display";

export { MONTHS_PER_YEAR };

/**
 * The view block one CPM rate buys. 1,000 — `Campaign.cpmViewUnit @default(1000)`
 * and lib/pay-cpm.ts's `DEFAULT_VIEW_UNIT`. A campaign CAN set another unit
 * (the schema allows it); the calculator does not expose that control because
 * "per 1,000 views" is what the owner's brief and the product both say, and a
 * unit selector would be a knob with nothing behind it on a landing page.
 */
export const CPM_VIEW_UNIT = 1000;

/**
 * Starting CPM rate, in dollars per {@link CPM_VIEW_UNIT} views.
 *
 * Sourced from components/campaigns/PayStructureForm.tsx's CPM-rate placeholder.
 * See the module header for why this and not the $2 in lib/pay-cpm.ts's prose.
 */
export const DEFAULT_CPM_RATE = 1.0;

/**
 * Rate slider bounds, in dollars per {@link CPM_VIEW_UNIT} views.
 *
 * ⚠️ A CONTROL RANGE, NOT A CLAIM ABOUT WHAT CAMPAIGNS PAY. `Campaign.cpmRate`
 * is `Decimal(12,4)` with no schema ceiling, and a campaign may set any rate;
 * {@link EARNINGS_DISCLOSURES.rate} says exactly that on the page.
 * {@link computeLandingEarnings} likewise accepts any rate the column can hold
 * and is tested well outside these bounds.
 *
 * The ceiling came DOWN from $10 after looking at the rendered control: with
 * MAX at 10, the $1.00 default sat at 7.7% of the track, so the opening value
 * read as a floor and the usable part of the range was squeezed into the first
 * tenth of a phone-width slider. At $5 the default sits at ~16% and the whole
 * lower range — where the honest numbers are — gets most of the travel. A
 * ceiling a visitor is unlikely to reach is not generosity; it is resolution
 * spent on a value nobody will pick.
 */
export const MIN_CPM_RATE = 0.25;
export const MAX_CPM_RATE = 5;
/**
 * Rate step. $0.25 — `Campaign.cpmRate` is `Decimal(12,4)`, so the column can
 * hold far finer rates; the step is a UI ergonomics choice on a phone, not a
 * precision limit. {@link computeLandingEarnings} accepts any rate the column
 * can store.
 */
export const CPM_RATE_STEP = 0.25;

/**
 * Starting monthly view total.
 *
 * ⚠️ READ THIS BEFORE CALLING IT AN ASSUMPTION. It is NOT a claim that a
 * RippleUGC creator gets 100,000 views a month — the product has no such
 * figure and this file would have no right to one. `views` is the visitor's
 * OWN number, and it is the first argument of the real engine
 * (`computeCpmPay(views, schedule)`): the calculator does not estimate it, it
 * asks for it. This constant exists only so the control opens somewhere in the
 * middle of its range instead of at zero, which is the "believable number with
 * ZERO typing" requirement. The label beside it says "your views", never
 * "typical views" — see {@link EARNINGS_DISCLOSURES.views}.
 */
export const DEFAULT_MONTHLY_VIEWS = 100_000;

/**
 * View slider bounds.
 *
 * ⚠️ THE CEILING IS A CONTROL BOUND ONLY. {@link computeLandingEarnings} is
 * exact for any view count (it is tested at 10^12 and 10^15); this pair sizes a
 * slider, nothing else.
 *
 * It came DOWN from 5,000,000 for the reason above: at that ceiling the
 * 100,000 default rendered at 2% of the track — visually pinned to the left
 * stop, indistinguishable from a minimum, with every believable creator value
 * crammed into the first fiftieth of the travel. At 1,000,000 the default sits
 * at exactly 10% and the control has 200 usable steps. A creator above a
 * million views a month does not need a landing page to tell them what they
 * are worth.
 */
export const MIN_MONTHLY_VIEWS = 0;
export const MAX_MONTHLY_VIEWS = 1_000_000;

export interface EarningsCalcInput {
  /** Total payable views across the visitor's campaigns for one month. */
  monthlyViews: number;
  /** Dollars per {@link CPM_VIEW_UNIT} views — the campaign's `cpmRate`. */
  cpmRate: number;
}

export interface EarningsCalcResult {
  /** Monthly CPM earnings in WHOLE CENTS. The exact, unrounded-away figure. */
  monthlyCents: number;
  /** {@link monthlyCents} as dollars. */
  monthlyDollars: number;
  /** Twelve monthly payouts — see {@link computeLandingEarnings}. */
  annualCents: number;
  annualDollars: number;
  /** The inputs after sanitisation, so the UI can echo what was actually used. */
  views: number;
  rate: number;
}

/**
 * Sanitise a view count the way lib/pay-cpm.ts does: non-finite, NaN, negative
 * and fractional inputs can never reach the arithmetic. `computeCpmPay` returns
 * $0 for `!Number.isFinite(views) || views <= 0`; this mirrors it exactly, and
 * additionally floors fractional views (a fractional view is not a thing, and
 * BigInt() throws on one).
 *
 * NOT clamped to {@link MAX_MONTHLY_VIEWS}: that constant bounds a SLIDER, not
 * the truth. A caller passing a billion views must get the honest answer for a
 * billion views, which is why the arithmetic below is exact at any magnitude.
 */
function sanitizeViews(views: number): number {
  if (!Number.isFinite(views) || views <= 0) return 0;
  return Math.floor(views);
}

/**
 * Sanitise a rate. Mirrors `computeCpmPay`'s base-rate guard (non-finite or
 * <= 0 pays nothing) and quantises to FOUR decimal places, which is exactly
 * what `Campaign.cpmRate @db.Decimal(12,4)` can store — so this function can
 * never compute against a rate the database could not hold.
 */
function sanitizeRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return Math.round(rate * 10_000) / 10_000;
}

/**
 * CPM earnings for one month, in whole cents.
 *
 * The formula is lib/pay-cpm.ts's base segment with no cap, no floor and no
 * tiers: `views x ratePerUnit / viewUnit`, rounded ONCE to whole cents,
 * HALF-UP — the same rounding mode (`Prisma.Decimal.ROUND_HALF_UP`) and the
 * same single application point, because a payable amount has to fit the
 * `Decimal(12,2)` money columns.
 *
 * ═══ WHY EXACT ARITHMETIC AND NOT `Math.round(views * rate / 1000 * 100)` ══
 *
 * BINARY DRIFT AT THE HALF-CENT BOUNDARY — MEASURED, NOT THEORISED. This is
 * the drift lib/pay-cpm.ts moved to Decimal to escape (its header names
 * `$2 x 333,333 / 1000`), and rounding half-up is where it surfaces. Three
 * cases where the float pipeline disagrees with `computeCpmPay`, checked
 * against the real engine and pinned in the parity test:
 *
 *     views   rate     true       engine   float   
 *     1,000   $1.005   100.5c     101c     100c    (1000 * 1.005 -> 1004.9999...)
 *     1,000   $0.285    28.5c      29c      28c
 *     1,000   $1.255   125.5c     126c     125c
 *
 * A rate with three decimals is not exotic — `Campaign.cpmRate` is
 * `Decimal(12,4)` precisely so a brand can set one. Every row above is the
 * calculator under-quoting the creator by a cent against the engine that pays
 * them, which is the wrong direction to be wrong in even at this size.
 *
 * ⚠️ MAGNITUDE IS **NOT** A DEMONSTRATED REASON, AND THIS COMMENT WILL NOT
 * PRETEND IT IS. An earlier draft claimed the integer product
 * `views x rateTenThousandths` silently overflows past
 * `Number.MAX_SAFE_INTEGER` and prints a wrong number. A bounded search for a
 * counterexample — the float form AND the same integer formula evaluated in
 * `Number`, swept across 10^11..10^15 views, several 4dp rates, and view
 * counts solved to land exactly on a rounding boundary — found NONE.
 *
 * What actually fixes the measured bug is doing the arithmetic in INTEGERS
 * instead of in floats. BigInt vs `Number` is a SECOND, separate question, and
 * the honest answer is: BigInt is exact by construction at any magnitude, while
 * `Number` integer arithmetic is exact only below 2^53 and I could not
 * construct an input where it actually fails. A hybrid was tried — `Number`
 * below the safe threshold, BigInt above it — and DELETED, because mutation
 * testing showed the second branch was untestable: inverting it (forcing either
 * path for all inputs) changed no observable behaviour on any input I could
 * find. An untestable branch that exists to handle a case nobody can produce is
 * not caution, it is an unproven claim wearing a conditional.
 *
 * So there is ONE path, BigInt, and the browser cost is already paid: this repo
 * ships `BigInt()` to the browser today (app/admin/components/costs/format.ts,
 * a formatting helper for an admin React table) in the same call form used
 * here.
 *
 * Exact integer form, with `r` = rate in ten-thousandths of a dollar:
 *
 *     cents = round_half_up( views x r / 100000 )
 *           = floor( (2 x views x r + 100000) / 200000 )        [views, r >= 0]
 *
 * (dollars = views x (r/10000) / 1000, and cents = dollars x 100, so the
 * denominator is 10000 x 1000 / 100 = 100000.) Both operands are non-negative
 * after sanitisation, so the floor-based half-up identity is valid — it is NOT
 * valid for negative numerators, which is why the guards above come first and
 * not as an afterthought.
 */
/**
 * dollars = views x (r / 10000) / 1000, and cents = dollars x 100, so
 * cents = views x r / 100000. Named rather than inlined because the same
 * divisor appears in both arithmetic paths and they must never disagree.
 */
const CENT_DIVISOR = 100_000;
/** The +1/2 of the half-up identity, pre-scaled by the divisor. */
const HALF = CENT_DIVISOR;
/** `BigInt(2)`, hoisted — see the note on {@link computeLandingEarnings}. */
const TWO = BigInt(2);

/**
 * ⚠️ `BigInt(2)` / `BigInt(HALF)`, NOT the `2n` / `100_000n` LITERALS.
 * `tsconfig.json` targets ES2017 and TypeScript rejects bigint literals below
 * ES2020 outright ("BigInt literals are not available when targeting lower
 * than ES2020") — the build fails, it is not a warning. The `BigInt()` CALL is
 * accepted because `lib` includes `esnext`, which types the global. Do not
 * "tidy" these back into literals; raising the repo-wide target to suit one
 * widget is not a trade this file gets to make.
 */
export function computeLandingEarnings(
  input: EarningsCalcInput,
): EarningsCalcResult {
  const views = sanitizeViews(input.monthlyViews);
  const rate = sanitizeRate(input.cpmRate);

  let monthlyCents = 0;
  if (views > 0 && rate > 0) {
    const r = BigInt(Math.round(rate * 10_000)); // ten-thousandths of a dollar
    const numerator = TWO * BigInt(views) * r + BigInt(HALF);
    monthlyCents = Number(numerator / (TWO * BigInt(CENT_DIVISOR)));
  }

  // Twelve MONTHLY payouts, not one annual computation. A RippleUGC pay cycle
  // settles and rounds per period (lib/pay-cycle-*.ts), so the year a creator
  // actually banks is the sum of twelve already-rounded months. Computing
  // `round(views x 12 x rate)` instead would differ by up to 11c and would be
  // modelling a payout nobody receives.
  const annualCents = monthlyCents * MONTHS_PER_YEAR;

  return {
    monthlyCents,
    monthlyDollars: monthlyCents / 100,
    annualCents,
    annualDollars: annualCents / 100,
    views,
    rate,
  };
}

/**
 * The assumptions, as the sentences the page prints beside the number.
 *
 * They live here, next to the arithmetic they describe, so a rate change cannot
 * land without the sentence about it being in the same diff — the owner's
 * "show the assumption next to the number" is a code-locality rule before it is
 * a layout one. A guard test asserts the component renders every one of them.
 */
export const EARNINGS_DISCLOSURES = {
  views:
    "Your views, not our estimate — total payable views across your campaigns in a month.",
  rate: `Campaigns set their own rate. $${DEFAULT_CPM_RATE.toFixed(2)} per ${CPM_VIEW_UNIT.toLocaleString("en-US")} views is the figure RippleUGC's own campaign pay form starts a brand on.`,
  shape:
    "Flat rate only — no cap, no minimum views, no rate tiers. A campaign can add any of those, and it changes this number.",
  cadence:
    "Paid per 1,000 views on the views your posts actually earn. Nothing here is guaranteed work.",
} as const;

/** "$1,234" — whole dollars, US separators. Cents are never shown: the inputs
 *  are a rounded view count and a stepped rate, so a cents digit would imply a
 *  precision the inputs do not have. */
export function formatEarnings(dollars: number): string {
  return `$${Math.round(dollars).toLocaleString("en-US")}`;
}

/** "100,000" / "1.2M" — compact view counts for a phone-width label. */
export function formatViews(views: number): string {
  if (views >= 1_000_000) {
    const m = views / 1_000_000;
    return `${m % 1 === 0 ? m : m.toFixed(1)}M`;
  }
  return views.toLocaleString("en-US");
}
