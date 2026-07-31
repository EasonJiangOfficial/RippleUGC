/**
 * lib/editor/__tests__/pay-rate.test.ts
 *
 * The editor pay RATE, and the arithmetic that forced it (owner spec Q16).
 *
 * Q16, verbatim: "Lower editor pay to fit 4 credits" … "The $15.00/job figure in
 * the domain core was an agent placeholder, NOT an owner number. It must come
 * down. Keep it a single configurable constant so the rate changes without a
 * code change."
 *
 * Q16 also states, verbatim, that "the actual rate is still underdetermined —
 * it depends on the dollar value of a credit, which depends on plan pricing,
 * which is not yet specified." So $2.00 is a DECIDED DEFAULT, not a derived
 * number. What this file pins is not that $2.00 is right — nobody can know that
 * yet — but that the rate is one changeable constant, that the v1 rate is
 * preserved so history never re-prices, and that the seat-cost arithmetic Q16
 * says "will resurface" is encoded rather than left in prose.
 */
import { describe, it, expect } from "vitest";
import {
  EDITOR_PAY_RATE_VERSION,
  EDITOR_PAY_RATE_CENTS_V1,
  EDITOR_PAY_RATE_CENTS_V2,
  editorPayCents,
} from "../earnings";

/** Spec Q7 — the monthly credit allotments the arithmetic rests on. */
const CREDITS_PER_MONTH = { PRO: 100, MAX: 500 } as const;
/** Spec Q1/Q16 — an edit costs 4 credits, out of the SAME plan allotment. */
const CREDITS_PER_EDIT = 4;

const maxEditsPerMonth = (credits: number): number => credits / CREDITS_PER_EDIT;

describe("the current editor pay rate", () => {
  it("is v2 at $2.00/job, in whole cents", () => {
    expect(EDITOR_PAY_RATE_VERSION).toBe(2);
    expect(EDITOR_PAY_RATE_CENTS_V2).toBe(200);
    expect(Number.isInteger(EDITOR_PAY_RATE_CENTS_V2)).toBe(true);
    expect(editorPayCents()).toBe(EDITOR_PAY_RATE_CENTS_V2);
  });

  it("PRESERVES v1 at $15.00 so historical accruals never re-price", () => {
    // Every EditorEarning row written before this change carries
    // `rateVersion = 1`, and $15.00 is what it was worth when it was earned.
    // Editing the v1 constant would silently restate history; correcting a rate
    // ADDS a version.
    expect(EDITOR_PAY_RATE_CENTS_V1).toBe(1500);
    expect(editorPayCents(1)).toBe(1500);
  });

  it("fails CLOSED on an unknown version — never silently free", () => {
    expect(() => editorPayCents(3)).toThrow(/unknown EDITOR_PAY_RATE_VERSION/);
    expect(() => editorPayCents(0)).toThrow();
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

  it("the rate is strictly below the old one — 'it must come down' is enforced", () => {
    expect(EDITOR_PAY_RATE_CENTS_V2).toBeLessThan(EDITOR_PAY_RATE_CENTS_V1);
  });
});
