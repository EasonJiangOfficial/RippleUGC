/**
 * lib/credits/__tests__/cash-value.test.ts
 *
 * WHAT A CREDIT IS WORTH (lib/credits/cash-value.ts).
 *
 * Owner, verbatim (2026-08-08): *"Editor should get credits and then the credits
 * can be withdrawn as money. One credit is $1 USD."*
 *
 * This is the first cash value a credit has ever had in this repo — Q16 said
 * outright that it was unspecified, and lib/credits/packs.ts deliberately stores
 * Stripe price IDs instead of amounts so no second source of truth could exist.
 * So the point of this file is not "100 is a nice number": it is that the
 * conversion exists in exactly ONE place, that it is integer-exact, and that it
 * never leaks a float into a money figure.
 */
import { describe, it, expect } from "vitest";
import { CREDIT_CENTS, creditsToCents, formatCredits } from "@/lib/credits/cash-value";
import { InvalidCreditEntryError } from "@/lib/credits/errors";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";

describe("the owner's number", () => {
  it("1 credit = $1.00 USD = 100 cents", () => {
    expect(CREDIT_CENTS).toBe(100);
  });

  it("converts WHOLE credits exactly", () => {
    expect(creditsToCents(1)).toBe(100);
    expect(creditsToCents(4)).toBe(400);
    expect(creditsToCents(0)).toBe(0);
    expect(creditsToCents(500)).toBe(50_000);
  });

  it("REFUSES a fractional credit rather than laundering a float through it", () => {
    // A caller holding 3.5 already has a float. The fix is to declare the figure
    // in cents (350), which is exact — not to convert it here.
    expect(() => creditsToCents(3.5)).toThrow(InvalidCreditEntryError);
    expect(() => creditsToCents(0.5)).toThrow(InvalidCreditEntryError);
    expect(() => creditsToCents(Number.NaN)).toThrow(InvalidCreditEntryError);
    expect(() => creditsToCents(Number.POSITIVE_INFINITY)).toThrow(InvalidCreditEntryError);
  });
});

describe("formatting is INTEGER arithmetic, never a float divide", () => {
  it("renders the figures this design actually uses", () => {
    expect(formatCredits(350)).toBe("3.50"); // the editor's share
    expect(formatCredits(50)).toBe("0.50"); // Ripple's retained margin
    expect(formatCredits(400)).toBe("4.00"); // what the creator paid
    expect(formatCredits(0)).toBe("0.00");
  });

  it("pads the fraction rather than truncating it", () => {
    expect(formatCredits(105)).toBe("1.05");
    expect(formatCredits(100)).toBe("1.00");
    expect(formatCredits(1)).toBe("0.01");
    expect(formatCredits(9)).toBe("0.09");
  });

  it("renders a negative honestly (a margin CAN be negative)", () => {
    expect(formatCredits(-50)).toBe("-0.50");
    expect(formatCredits(-1100)).toBe("-11.00");
  });

  it("is exact at the top of the safe-integer range, where `x / 100` is not", () => {
    // The whole point of the modulo-subtraction form: the quotient is computed
    // from an EXACT multiple of 100, so no intermediate rounding can occur.
    const big = 9_007_199_254_740_900; // a multiple of 100, still a safe integer
    expect(formatCredits(big)).toBe("90071992547409.00");
    expect(formatCredits(big + 7)).toBe("90071992547409.07");
  });

  it("refuses a fractional cent instead of rounding it silently", () => {
    expect(() => formatCredits(3.5)).toThrow(InvalidCreditEntryError);
    expect(() => formatCredits(Number.NaN)).toThrow(InvalidCreditEntryError);
  });

  it("round-trips whole credits through both helpers", () => {
    for (const credits of [0, 1, 4, 7, 100, 500, 750]) {
      expect(formatCredits(creditsToCents(credits))).toBe(`${credits}.00`);
    }
  });
});

describe("what a $1 credit IMPLIES elsewhere — the half of this pair that lives in Stripe", () => {
  /**
   * ⚠️ FINDING, ENCODED RATHER THAN LEFT IN PROSE. A credit's cash value is only
   * meaningful if credits are SOLD at that value. Every price in this product
   * lives in Stripe behind an env-var price id, by deliberate design
   * (lib/credits/packs.ts: "the money lives in Stripe, and a dollar figure
   * duplicated here would be a second source of truth"). So this repo can state
   * the face value and CANNOT check the sale price. These tests pin the implied
   * numbers so the discrepancy is visible to the next person instead of being
   * rediscovered.
   */
  /**
   * ⬅️ UPDATED 2026-08-08, NOT LOOSENED. A fourth pack was added BELOW the
   * Starter — `refill`, 25 credits — because the ladder's floor was $100 and
   * the commonest top-up moment in this product is "I am 2 credits short of the
   * edit in front of me". The list is still a LITERAL and must stay one: the
   * whole value of this guard is that changing the ladder forces a human to
   * re-read what the owner has to create in Stripe. Deriving the expectation
   * from `CREDIT_PACKS` would make it pass for any ladder at all.
   *
   * ⬅️ A FIFTH PACK ON 2026-09-01: `agency`, ABOVE the Studio. It was 1750
   * credits; RAISED TO 1800 ON 2026-09-05 because the owner moved
   * `DEFAULT_PLATFORM_COUNT` from the measured median 3 to 4, which re-priced
   * 300-posted-and-edited from 1650 to 1800 credits and left the top rung
   * unable to cover the scale it is named for. Owner: *"agency package should be
   * 1800 then"*.
   *
   * ⚠️ SO THE STRIPE PRICE THE OWNER STILL HAS TO CREATE IS $1800, NOT $1750.
   * That is the whole point of this guard being a LITERAL: the number moved, and
   * a human has to re-read what must exist in Stripe. The pack stays INERT until
   * `STRIPE_CREDIT_PACK_AGENCY_PRICE_ID` is set, so nothing is mis-sold in the
   * meantime.
   * Owner: *"Some posts like 300 videos a month. There's no credit package that
   * will suit that right now."* 300 videos posted and edited is 1650 credits,
   * so the ladder's top rung covered under half of its heaviest customer. The
   * list below is still a LITERAL for the same reason it always was.
   *
   * SO: the owner must create FIVE one-time Stripe prices, named by
   * `STRIPE_CREDIT_PACK_REFILL_PRICE_ID`, `STRIPE_CREDIT_TOPUP_PRICE_ID`,
   * `STRIPE_CREDIT_PACK_CREATOR_PRICE_ID`, `STRIPE_CREDIT_PACK_STUDIO_PRICE_ID`
   * and `STRIPE_CREDIT_PACK_AGENCY_PRICE_ID`. A pack whose id is unset is inert
   * (`sellablePacks`, and `GET /api/credits/packs`, which is what stops
   * /credits offering it).
   *
   * ⚠️ FACE VALUE IS NOT THE PRICE ANY MORE, AND THIS TEST IS ABOUT FACE VALUE.
   * Owner, same day: *"As the credit packages increase add some discounts"* —
   * so the bigger rungs are SOLD BELOW the $1.00/credit face value computed
   * here (the intent is $0.95 / $0.90 / $0.85 / $0.80 per credit). This
   * assertion is unaffected: `creditsToCents` converts CREDITS TO FACE VALUE,
   * which is what a credit is worth when spent, not what it was bought for.
   * The discount lives in Stripe and is derived from there at request time
   * (`packSavingPercent`, lib/credits/packs.ts) precisely so no second copy of
   * a price exists in this repo to disagree with it.
   */
  it("implies pack FACE VALUES of $25 / $100 / $300 / $750 / $1800 — NOT verifiable from this repo", () => {
    const implied = CREDIT_PACKS.map((p) => creditsToCents(p.credits) / 100);
    expect(implied).toEqual([25, 100, 300, 750, 1800]);
    // And there is genuinely no amount stored next to them to compare against —
    // only a price-id env var name. That absence is the design, not an omission.
    for (const pack of CREDIT_PACKS) {
      expect(pack).not.toHaveProperty("priceCents");
      expect(pack.priceEnvVar).toMatch(/^STRIPE_/);
    }
  });

  it("implies $56 (PRO) and $80 (MAX) of credit face value per month (2026-10-21)", () => {
    // ⬅️ 2026-08-08: the allotments were re-derived (100→90, 500→190) against
    // the partner's and the editor's real costs. The figures below therefore
    // moved with them — and the interesting fact is what happened to the
    // RELATIONSHIP: face value used to EXCEED the plan price on PRO ($100 of
    // credits on a $129 plan is fine, but $500 on a $349 plan was not), and now
    // it sits comfortably under it on both tiers.
    expect(creditsToCents(MONTHLY_CREDIT_ALLOTMENT.PRO)).toBe(5_600);
    expect(creditsToCents(MONTHLY_CREDIT_ALLOTMENT.MAX)).toBe(8_000);
  });

  it("⛳ a month of credits is worth LESS than the plan it comes with, on BOTH tiers", () => {
    // ⬅️ ADDED with the ladder. A credit is $1 and can be spent entirely on
    // edits, so face value is the FLOOR on what a month of a plan can cost
    // Ripple in editor pay alone. If it ever exceeded the plan price, the tier
    // would be loss-making by construction before a single partner post.
    // Prices are read from the display module rather than typed, so a price cut
    // re-opens this rather than silently invalidating it.
    expect(creditsToCents(MONTHLY_CREDIT_ALLOTMENT.PRO)).toBeLessThan(
      MONTHLY_LIST_PRICE.pro * 100,
    );
    expect(creditsToCents(MONTHLY_CREDIT_ALLOTMENT.MAX)).toBeLessThan(
      MONTHLY_LIST_PRICE.max * 100,
    );
  });

  it("prices one edit at $4.00 of face value to the creator", () => {
    expect(creditsToCents(priceCredits("EDIT", 1))).toBe(400);
  });
});
