/**
 * Hyper Credits — WHAT A CREDIT IS WORTH IN MONEY.
 *
 * Owner, verbatim (2026-08-08): *"Editor should get credits and then the
 * credits can be withdrawn as money. **One credit is $1 USD**."*
 *
 * That sentence is the first time a credit has had a cash value anywhere in
 * this repo. Before it, the value was deliberately absent: `lib/credits/packs.
 * ts` names Stripe PRICE IDS rather than dollar amounts ("the money lives in
 * Stripe, and a dollar figure duplicated here would be a second source of
 * truth"), and spec Q16 states outright that the editor rate "depends on the
 * dollar value of a credit, which depends on plan pricing, which is not yet
 * specified". So this module resolves a question the codebase had been careful
 * NOT to answer by guessing. It is the owner's number, not a derived one.
 *
 * ═══ WHY THIS IS ONE CONSTANT AND NOT A VERSIONED TABLE ════════════════════
 * `rates.ts` and `editorPayCents` are versioned because a STORED ROW stamps the
 * version that priced it (`CreditLedgerEntry.rateVersion`,
 * `EditorEarning.rateVersion`), and re-pricing a stamped row is the failure that
 * versioning exists to prevent.
 *
 * NOTHING STAMPS THIS. It is a DEFINITION used to DERIVE a rate, and every
 * figure derived from it is frozen at the moment of derivation into a versioned
 * constant (`EDITOR_PAY_RATE_CENTS_V3 = 350` is a literal, not
 * `creditsToCents(3.5)`). A version number nobody records would be ceremony that
 * reads as a safety property while providing none. If the owner ever re-values a
 * credit, the correct response is to PUBLISH A NEW PAY-RATE VERSION — history
 * stays intact because each `EditorEarning` already carries an absolute
 * `amountCents` and the version that set it.
 *
 * ⚠️ THIS CONSTANT IS ONLY HALF OF A PAIR, AND THE OTHER HALF IS IN STRIPE.
 * If a credit is worth $1.00, then the packs in `lib/credits/packs.ts` (100 /
 * 300 / 750 credits) must sell for $100 / $300 / $750, and PRO's 100-credit and
 * MAX's 500-credit monthly allotments (Q7) are $100 and $500 of face value per
 * month. NOTHING IN THIS REPO CAN VERIFY THAT — those prices live in Stripe,
 * behind env-var price ids. Selling credits below face value would make the
 * editing margin (below) illusory. Flagged for the owner; see
 * docs/plans/ripple-v2-spec-decisions.md.
 *
 * PURE: no Prisma, no I/O, one import of ./errors. Worker-safe by construction.
 */
import { InvalidCreditEntryError } from "./errors";

/**
 * THE credits↔money relationship. 1 credit = $1.00 USD = 100 cents.
 *
 * Named ONCE so nobody re-derives it from a plan price, a pack price, or an
 * editor rate. Cents (not dollars) because every money figure in this codebase
 * is an integer minor unit — `EditorEarning.amountCents` is an `Int` precisely
 * so money is never a float.
 *
 * ═══ THIS IS WHY THERE IS NO FRACTIONAL-CREDIT TYPE ════════════════════════
 * The one fractional quantity the owner named — the editor's 3.5 credits per
 * edit — is EXACTLY 350 cents at this rate. A cent IS the credit's subunit
 * (1/100 of a credit), so the existing integer cents column already expresses
 * every figure in the design exactly: no fixed-point subunit type, no rounding
 * rule, no remainder to allocate, and no float anywhere. Credits stay whole
 * integers on the LEDGER side (`lib/credits/rates.ts`, "always a positive
 * integer") and money stays whole cents on the EARNING side. Neither contract
 * is relaxed.
 */
export const CREDIT_CENTS = 100;

/**
 * Convert WHOLE credits to cents. Whole in, exact out.
 *
 * Refuses a fractional input rather than converting it: a caller holding `3.5`
 * already has a float, and the fix is to declare the figure in CENTS (350),
 * which is exact, not to launder the float through this function.
 */
export function creditsToCents(wholeCredits: number): number {
  if (!Number.isSafeInteger(wholeCredits)) {
    throw new InvalidCreditEntryError(
      `creditsToCents takes WHOLE credits (declare a fractional credit figure ` +
        `directly in cents — 3.5 credits is 350) , got ${wholeCredits}`,
    );
  }
  return wholeCredits * CREDIT_CENTS;
}

/**
 * Render a cents figure as a credit amount for a human: `350 -> "3.50"`,
 * `50 -> "0.50"`, `-50 -> "-0.50"`.
 *
 * INTEGER ARITHMETIC ONLY — `Math.trunc` for the whole part and a zero-padded
 * remainder for the fraction. No `/ 100` into a float and no `toFixed`, so the
 * string is exact for every representable amount rather than for the ones
 * IEEE-754 happens to get right. 0.5 and 3.5 are exactly representable, which is
 * the trap: the next figure the owner picks may not be.
 */
export function formatCredits(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new InvalidCreditEntryError(
      `formatCredits takes a whole number of cents, got ${cents}`,
    );
  }
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const fraction = abs % CREDIT_CENTS;
  // `(abs - fraction)` is an EXACT multiple of CREDIT_CENTS, so this division is
  // exact for every safe integer — unlike `Math.trunc(abs / CREDIT_CENTS)`,
  // whose intermediate quotient is a rounded float.
  const whole = (abs - fraction) / CREDIT_CENTS;
  const width = String(CREDIT_CENTS).length - 1;
  return `${negative ? "-" : ""}${whole}.${String(fraction).padStart(width, "0")}`;
}
