/**
 * lib/editor/__tests__/pay-rate.test.ts
 *
 * The editor pay RATE, and the arithmetic that forced it (owner spec Q16, then
 * the owner's 2026-08-08 answer that finally settled it).
 *
 * Q16, verbatim: "Lower editor pay to fit 4 credits" … "The $15.00/job figure in
 * the domain core was an agent placeholder, NOT an owner number. It must come
 * down. Keep it a single configurable constant so the rate changes without a
 * code change."
 *
 * Q16 also stated that "the actual rate is still underdetermined — it depends on
 * the dollar value of a credit, which depends on plan pricing, which is not yet
 * specified", which is why v2 was a DECIDED DEFAULT ($2.00) rather than a
 * derived number.
 *
 * ═══ THAT DEPENDENCY IS NOW RESOLVED (owner, 2026-08-08) ═══════════════════
 *   "it should cost 4 credits to edit and ripple takes a .50 credit cut"
 *   "when the user pays it should just give 3.5 credits per vid it doesnt have
 *    to send .5 credits to the platform I dont think right?"
 *   "Editor should get credits and then the credits can be withdrawn as money.
 *    One credit is $1 USD."
 *
 * So v3 = 3.5 credits = **350 cents**, and it is DERIVED, not decided. What this
 * file pins: that the derivation holds (4 × 100 − 50 = 350), that v1 and v2
 * still report their ORIGINAL figures so no historical accrual re-prices, that
 * the 0.50 is a subtraction and not a transfer, and that the seat-cost
 * arithmetic Q16 says "will resurface" is encoded rather than left in prose.
 */
import { describe, it, expect } from "vitest";
import {
  EDITOR_PAY_RATE_VERSION,
  EDITOR_PAY_RATE_CENTS_V1,
  EDITOR_PAY_RATE_CENTS_V2,
  EDITOR_PAY_RATE_CENTS_V3,
  editorPayCents,
  editorPayCreditsLabel,
  rippleRetainedCentsPerEdit,
} from "../earnings";
import { CREDIT_CENTS, formatCredits } from "@/lib/credits/cash-value";
import { CREDIT_RATE_VERSION, priceCredits } from "@/lib/credits/rates";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

/**
 * Spec Q7 — the monthly credit allotments the arithmetic rests on. READ FROM
 * THE POLICY MODULE, not re-typed: a future allotment change must re-open this
 * arithmetic (Q16 says so explicitly), and a hard-coded copy would let it drift
 * silently instead.
 */
const CREDITS_PER_MONTH = MONTHLY_CREDIT_ALLOTMENT;
/** Spec Q1/Q16 — an edit costs 4 credits, out of the SAME plan allotment. */
const CREDITS_PER_EDIT = priceCredits("EDIT", 1);

const maxEditsPerMonth = (credits: number): number => credits / CREDITS_PER_EDIT;

describe("the current editor pay rate", () => {
  it("is v3 at 3.5 credits = $3.50/job, in whole cents", () => {
    expect(EDITOR_PAY_RATE_VERSION).toBe(3);
    expect(EDITOR_PAY_RATE_CENTS_V3).toBe(350);
    expect(Number.isInteger(EDITOR_PAY_RATE_CENTS_V3)).toBe(true);
    expect(editorPayCents()).toBe(EDITOR_PAY_RATE_CENTS_V3);
    // The owner's own unit. 350 cents IS 3.5 credits — one number, two names.
    expect(editorPayCreditsLabel()).toBe("3.50");
  });

  it("PRESERVES v1 at $15.00 so historical accruals never re-price", () => {
    // Every EditorEarning row written before the v2 change carries
    // `rateVersion = 1`, and $15.00 is what it was worth when it was earned.
    // Editing the v1 constant would silently restate history; correcting a rate
    // ADDS a version.
    expect(EDITOR_PAY_RATE_CENTS_V1).toBe(1500);
    expect(editorPayCents(1)).toBe(1500);
  });

  it("PRESERVES v2 at $2.00 — the SAME rule, now that v2 is itself history", () => {
    // v2 rows were accrued while a credit had no cash value at all. They keep
    // reporting $2.00; the owner setting 1 credit = $1 does not retroactively
    // re-value work that was already done.
    expect(EDITOR_PAY_RATE_CENTS_V2).toBe(200);
    expect(editorPayCents(2)).toBe(200);
  });

  it("fails CLOSED on an unknown version — never silently free", () => {
    // ⬅️ INVERTED when v3 was published: 3 is now a REAL version, so the
    // unknown-version probe moved up to 4. Deleting this test would have
    // removed the only proof that an unpriced accrual cannot fall through.
    expect(() => editorPayCents(4)).toThrow(/unknown EDITOR_PAY_RATE_VERSION/);
    expect(() => editorPayCents(0)).toThrow();
    expect(() => editorPayCents(-1)).toThrow();
  });
});

describe("v3 is DERIVED, not decided — and the derivation is pinned HERE, not in source", () => {
  /**
   * `EDITOR_PAY_RATE_CENTS_V3` is a frozen literal `350` on purpose: a published
   * rate that recomputed itself from `priceCredits("EDIT")` would silently
   * re-price every historical accrual the day a new rate table lands. The
   * derivation therefore lives in this test, so a change to the edit price or to
   * a credit's cash value turns THIS red and forces a deliberate v4.
   */
  it("4 credits charged − 0.50 retained = 3.50 to the editor, exactly", () => {
    const chargedCents = priceCredits("EDIT", 1) * CREDIT_CENTS;
    expect(chargedCents).toBe(400);
    expect(chargedCents - EDITOR_PAY_RATE_CENTS_V3).toBe(50);
    expect(formatCredits(chargedCents - EDITOR_PAY_RATE_CENTS_V3)).toBe("0.50");
  });

  it("the creator's charge is STILL 4 WHOLE credits — the split changed nothing on the debit side", () => {
    // The fractional number never becomes a rate. rates.ts stays integer-only
    // and unversioned by this change.
    expect(priceCredits("EDIT", 1)).toBe(4);
    expect(Number.isInteger(priceCredits("EDIT", 1))).toBe(true);
    expect(CREDIT_RATE_VERSION).toBe(1);
  });

  it("1 credit = 100 cents, named once", () => {
    expect(CREDIT_CENTS).toBe(100);
    expect(formatCredits(EDITOR_PAY_RATE_CENTS_V3)).toBe("3.50");
  });

  it("every cent figure is a whole cent — no rounding rule is ever exercised", () => {
    for (const v of [1, 2, 3]) {
      expect(Number.isInteger(editorPayCents(v))).toBe(true);
    }
    expect(Number.isInteger(rippleRetainedCentsPerEdit())).toBe(true);
  });
});

describe("Ripple's 0.50 is a SUBTRACTION, never a transfer", () => {
  it("is derived from the two versions, and equals 50 cents today", () => {
    expect(rippleRetainedCentsPerEdit()).toBe(50);
    expect(rippleRetainedCentsPerEdit(EDITOR_PAY_RATE_VERSION, CREDIT_RATE_VERSION)).toBe(50);
  });

  it("reproduces a HISTORICAL margin from the row's own stamps, not today's defaults", () => {
    // A v2 accrual against the v1 rate table earned $2.00 out of a $4.00 charge,
    // so its margin was $2.00 — and it must keep reading $2.00 forever.
    expect(rippleRetainedCentsPerEdit(2, 1)).toBe(200);
    // A v1 accrual was a LOSS of $11.00 per edit. Returned honestly, not clamped
    // to zero: a silently floored margin is how an unprofitable rate hides.
    expect(rippleRetainedCentsPerEdit(1, 1)).toBe(400 - 1500);
    expect(rippleRetainedCentsPerEdit(1, 1)).toBeLessThan(0);
  });

  it("the editor is never owed more than the creator paid", () => {
    // The one invariant that must hold for every published pay version against
    // the CURRENT charge, or Ripple pays out money it never took in.
    expect(EDITOR_PAY_RATE_CENTS_V3).toBeLessThan(priceCredits("EDIT", 1) * CREDIT_CENTS);
  });

  it("fails CLOSED on an unknown version on EITHER side", () => {
    expect(() => rippleRetainedCentsPerEdit(4)).toThrow();
    expect(() => rippleRetainedCentsPerEdit(3, 999)).toThrow();
  });
});

describe("the Q16 arithmetic that forced the rate down", () => {
  it("PRO = 25 edits/month and MAX = 125 edits/month", () => {
    expect(maxEditsPerMonth(CREDITS_PER_MONTH.PRO)).toBe(25);
    expect(maxEditsPerMonth(CREDITS_PER_MONTH.MAX)).toBe(125);
  });

  it("shows why $15/job could not stand: $375 and $1,875 per seat per month", () => {
    // Q16's own figures, encoded so a future allotment or edit-price change
    // re-opens this test rather than quietly invalidating a comment.
    const proCostV1 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.PRO) * EDITOR_PAY_RATE_CENTS_V1) / 100;
    const maxCostV1 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.MAX) * EDITOR_PAY_RATE_CENTS_V1) / 100;
    expect(proCostV1).toBe(375);
    expect(maxCostV1).toBe(1875);
  });

  it("v2 caps worst-case editor cost at $50 (PRO) and $250 (MAX) per seat per month", () => {
    const proCostV2 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.PRO) * EDITOR_PAY_RATE_CENTS_V2) / 100;
    const maxCostV2 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.MAX) * EDITOR_PAY_RATE_CENTS_V2) / 100;
    expect(proCostV2).toBe(50);
    expect(maxCostV2).toBe(250);

    // A 7.5× reduction. ⚠️ This is NOT a margin claim: Q16 is explicit that any
    // margin claim is unverified until plan pricing exists. It only bounds the
    // exposure the old placeholder created.
    expect(EDITOR_PAY_RATE_CENTS_V1 / EDITOR_PAY_RATE_CENTS_V2).toBe(7.5);
  });

  it("the rate is strictly below the $15 placeholder — 'it must come down' is enforced", () => {
    // ⬅️ WIDENED when v3 was published, not deleted. Q16's instruction was
    // relative to the $15 PLACEHOLDER, so the constraint is "< v1", and it must
    // keep holding for EVERY published version — including the ones added after
    // this line was written.
    expect(EDITOR_PAY_RATE_CENTS_V2).toBeLessThan(EDITOR_PAY_RATE_CENTS_V1);
    expect(EDITOR_PAY_RATE_CENTS_V3).toBeLessThan(EDITOR_PAY_RATE_CENTS_V1);
  });

  it("v3 went UP against v2, and that is NOT a violation of Q16", () => {
    // Stated plainly so nobody "fixes" it back down. v2 was a guess made while a
    // credit had no cash value; v3 is the owner's arithmetic. Q16's real
    // constraint is that editor pay FITS INSIDE the 4-credit charge, and $3.50
    // out of $4.00 does. It also moves the accepted claim-rate risk the right
    // way: a rate too low to attract Ripple's 2 editors is now less likely.
    expect(EDITOR_PAY_RATE_CENTS_V3).toBeGreaterThan(EDITOR_PAY_RATE_CENTS_V2);
    expect(EDITOR_PAY_RATE_CENTS_V3).toBeLessThan(priceCredits("EDIT", 1) * CREDIT_CENTS);
  });
});

describe("the Q16 constraint, RE-RUN with a credit finally worth something", () => {
  /**
   * ⚠️ THIS IS THE FINDING, ENCODED. Q16's constraint is
   * `rate < (plan price ÷ max edits per month)`. Until 2026-08-08 the left side
   * was a guess and the right side was unknown. Now the left side is $3.50 and
   * the right side has a FLOOR — a credit is worth $1, so a month's allotment
   * has a face value — but the actual plan PRICE still lives in Stripe and
   * cannot be read from this repo. So this suite pins the arithmetic and is
   * explicit about the assumption it rests on.
   */
  const faceValueDollars = (credits: number) => (credits * CREDIT_CENTS) / 100;
  const editorCostDollars = (credits: number) =>
    (maxEditsPerMonth(credits) * EDITOR_PAY_RATE_CENTS_V3) / 100;

  it("worst-case editor cost at v3 is $87.50 (PRO) and $437.50 (MAX) per seat per month", () => {
    expect(editorCostDollars(CREDITS_PER_MONTH.PRO)).toBe(87.5);
    expect(editorCostDollars(CREDITS_PER_MONTH.MAX)).toBe(437.5);
  });

  it("a month of credits has a FACE VALUE of $100 (PRO) and $500 (MAX)", () => {
    expect(faceValueDollars(CREDITS_PER_MONTH.PRO)).toBe(100);
    expect(faceValueDollars(CREDITS_PER_MONTH.MAX)).toBe(500);
  });

  it("the margin is 12.5% OF CREDITS SPENT ON EDITING — and only if credits are SOLD at face value", () => {
    // 0.50 retained out of every 4 charged.
    expect(rippleRetainedCentsPerEdit() / (priceCredits("EDIT", 1) * CREDIT_CENTS)).toBe(0.125);

    // ⚠️ UNVERIFIABLE FROM THIS REPO, DELIBERATELY LEFT AS A COMPARISON RATHER
    // THAN AN ASSERTION ABOUT REALITY: plan prices and credit-pack prices live
    // in Stripe behind env-var price ids (lib/credits/packs.ts stores IDs, never
    // amounts). If PRO sells for less than its $100 face value, credits go out
    // below $1 and this margin is illusory. Flagged for the owner.
    expect(editorCostDollars(CREDITS_PER_MONTH.PRO)).toBeLessThan(
      faceValueDollars(CREDITS_PER_MONTH.PRO),
    );
    expect(editorCostDollars(CREDITS_PER_MONTH.MAX)).toBeLessThan(
      faceValueDollars(CREDITS_PER_MONTH.MAX),
    );
  });
});
