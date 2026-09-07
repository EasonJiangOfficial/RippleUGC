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
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import {
  BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";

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
    // ⬅️ 2026-08-08: the pricing ladder APPENDED rate table v2, and EDIT did
    // NOT move (4 in both) — exactly why `EDITOR_PAY_RATE_CENTS_V3 = 350` did
    // not have to. 2026-08-12's v3 (per-platform PREMIUM_POST pricing) ALSO
    // left EDIT untouched, so the chain now covers three versions, not two.
    // Both facts are asserted, so a future version that DOES move the edit
    // price turns this red and forces a deliberate pay v4.
    expect(CREDIT_RATE_VERSION).toBe(3);
    expect(priceCredits("EDIT", 1, 1)).toBe(priceCredits("EDIT", 1, 2));
    expect(priceCredits("EDIT", 1, 2)).toBe(priceCredits("EDIT", 1, 3));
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
  it("⬅️ RE-RUN 2026-08-08: PRO = 22.5 edits/month and MAX = 47.5 edits/month", () => {
    // Q16 said explicitly that a future allotment change must RE-OPEN this
    // arithmetic, and the pricing ladder did exactly that (PRO 100→55, MAX
    // 500→190). Fractional now, and deliberately not rounded: the ceiling is a
    // COST bound, and rounding it down would understate worst-case exposure.
    expect(maxEditsPerMonth(CREDITS_PER_MONTH.PRO)).toBe(22.5);
    expect(maxEditsPerMonth(CREDITS_PER_MONTH.MAX)).toBe(47.5);
  });

  it("shows why $15/job could not stand: $375 and $1,875 per seat per month", () => {
    // Q16's own figures, encoded so a future allotment or edit-price change
    // re-opens this test rather than quietly invalidating a comment.
    const proCostV1 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.PRO) * EDITOR_PAY_RATE_CENTS_V1) / 100;
    const maxCostV1 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.MAX) * EDITOR_PAY_RATE_CENTS_V1) / 100;
    // ⬅️ RE-COMPUTED against the 2026-08-08 allotments (was $375 / $1,875 at
    // 100/500 credits). The CONCLUSION is unchanged and is what the test is
    // really for: $15/job exceeds the whole plan price on both tiers ($149 and
    // $349), so it could never have stood.
    expect(proCostV1).toBe(337.5);
    expect(maxCostV1).toBe(712.5);
    expect(proCostV1).toBeGreaterThan(MONTHLY_LIST_PRICE.pro);
    expect(maxCostV1).toBeGreaterThan(MONTHLY_LIST_PRICE.max);
  });

  it("v2 caps worst-case editor cost at $45 (PRO) and $95 (MAX) per seat per month", () => {
    const proCostV2 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.PRO) * EDITOR_PAY_RATE_CENTS_V2) / 100;
    const maxCostV2 =
      (maxEditsPerMonth(CREDITS_PER_MONTH.MAX) * EDITOR_PAY_RATE_CENTS_V2) / 100;
    // ⬅️ RE-COMPUTED against the 2026-08-08 allotments (was $50 / $250).
    expect(proCostV2).toBe(45);
    expect(maxCostV2).toBe(95);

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

  it("⛳ worst-case editor cost at v3 is $78.75 (PRO) and $166.25 (MAX) per seat per month", () => {
    // ⬅️ THE NUMBER THE 2026-08-08 ALLOTMENTS WERE SIZED AGAINST. This is not a
    // consequence of the ladder, it is the INPUT to it: 90 and 190 credits were
    // chosen so that a customer spending EVERY credit on edits still leaves a
    // ~30% floor. Was $87.50 / $437.50 — the MAX figure exceeded the entire
    // $349 plan price at the old 500-credit allotment.
    expect(editorCostDollars(CREDITS_PER_MONTH.PRO)).toBe(78.75);
    expect(editorCostDollars(CREDITS_PER_MONTH.MAX)).toBe(166.25);
  });

  it("⛔ BOTH FLOORS ARE ABOVE WATER — PRO 30%, MAX 31% (owner, 2026-08-31)", () => {
    // ⬅️ ADDED 2026-08-08. Q16's constraint was "rate < plan price ÷ max edits",
    // which only bounded the LOSS. The owner's ladder set a TARGET instead, and
    // this is it — computed from the real plan prices and the real bundled-campaign
    // cost rather than asserted as prose.
    //
    // ⚠️ THE BUNDLED BOOSTED CAMPAIGNS ARE SUBTRACTED FIRST, and that ordering is
    // the arithmetic rather than presentation: at $25/month of partner cost EACH,
    // carried whether or not the customer spends a single credit.
    //
    // ⛳⛳ IT IS THE **INCLUSION** THAT IS SUBTRACTED, NEVER THE CEILING. Owner,
    // 2026-08-31: *"no for pro it's 1 boosted campaign included, with a ceiling
    // of 3"*. A revision that briefly made all THREE free put this figure at
    // −$4.75 (a LOSS on every Pro subscriber). With one included it is
    // $149 − $25 − $78.75 = $45.25, a 30% floor, and Pro's 2nd and 3rd deals
    // are REVENUE (30 credits = $30 against $25 of partner cost) rather than
    // cost. Do not re-point this at BOOSTED_CAMPAIGN_CEILING.
    //
    // ⛳⛳ MAX IS THE SAME LESSON, LEARNED TWICE. Later on 2026-08-31 MAX's
    // INCLUSION was briefly `Infinity` too, which put its worst case at
    // −Infinity: unbounded partner cost against a fixed $349. The owner's
    // actual model is *"3 boosted ugc deals are included in the subscription,
    // and the user can spend credits to do new ones for unlimited amount after
    // that theres no cap of how many they can pay for"* — so 3 x $25 = $75 is
    // bundled and everything above it is SOLD. Only the CEILING is unbounded,
    // and an unbounded ceiling costs nothing: those deals are revenue.
    //
    // This is the WORST case (every credit on editing). Realistic usage is a mix,
    // which the owner modelled at ~46% and ~45%.
    const bundledCost = (tier: "pro" | "max") =>
      (INCLUDED_BOOSTED_CAMPAIGNS[tier === "pro" ? "PRO" : "MAX"] *
        BOOSTED_CAMPAIGN_COST_CENTS_PER_MONTH) /
      100;
    const proMargin =
      MONTHLY_LIST_PRICE.pro - bundledCost("pro") - editorCostDollars(CREDITS_PER_MONTH.PRO);
    const maxMargin =
      MONTHLY_LIST_PRICE.max - bundledCost("max") - editorCostDollars(CREDITS_PER_MONTH.MAX);
    expect(bundledCost("pro")).toBe(25);
    expect(bundledCost("max")).toBe(75);
    expect(proMargin).toBe(45.25);
    expect(Math.round((proMargin / MONTHLY_LIST_PRICE.pro) * 100)).toBe(30);
    // $349 − $75 bundled − $166.25 of editor pay = $107.75, a 31% floor: the
    // top tier is the better one, which is the shape it should have had all
    // along. Every deal past the included 3 improves it further.
    expect(maxMargin).toBe(107.75);
    expect(Math.round((maxMargin / MONTHLY_LIST_PRICE.max) * 100)).toBe(31);
  });

  it("📌 HISTORY: v2's UNTAKEN LEVER — a 3-credit flat premium post would have lifted PRO's floor to ~36%", () => {
    // ⬅️ RECORDED, NOT TAKEN, AND NOW SUPERSEDED. The owner considered repricing
    // v2's FLAT premium post from 2 to 3 credits on 2026-08-08 and kept it at 2
    // — encoded here as a decision on the record. `priceCredits("PREMIUM_POST",
    // 1, 2)` PINS THE HISTORICAL v2 PRICE explicitly (not the current default,
    // which is v3's 0.5-per-platform since 2026-08-12) precisely so this
    // arithmetic keeps describing what it always described, rather than
    // silently starting to describe a different lever the day the table moved.
    //
    // The mechanism: 90 credits buys FEWER premium posts at 3, so the worst case
    // (all editing) is untouched — what improves is the margin on the action
    // itself, 40% → 60%, and therefore every realistic mix.
    const PARTNER_COST_PER_PREMIUM_POST = 1.2;
    const marginAt = (credits: number) =>
      (credits * CREDIT_CENTS) / 100 - PARTNER_COST_PER_PREMIUM_POST;
    expect(marginAt(priceCredits("PREMIUM_POST", 1, 2))).toBeCloseTo(0.8, 10); // 40% of $2
    expect(marginAt(3)).toBeCloseTo(1.8, 10); // 60% of $3
    // …and the flat price v2 actually kept.
    expect(priceCredits("PREMIUM_POST", 1, 2)).toBe(2);
  });

  it("a month of credits has a FACE VALUE of $90 (PRO) and $190 (MAX)", () => {
    expect(faceValueDollars(CREDITS_PER_MONTH.PRO)).toBe(90);
    expect(faceValueDollars(CREDITS_PER_MONTH.MAX)).toBe(190);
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
