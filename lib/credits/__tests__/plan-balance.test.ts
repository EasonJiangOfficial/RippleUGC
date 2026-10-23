/**
 * Plan pile vs purchased pile — spend plan-first, refund packs-first.
 */
import { describe, expect, it } from "vitest";
import {
  nextPlanBalanceCredits,
  refundPlanAmountCredits,
  resolvePlanAmountCredits,
} from "@/lib/credits/plan-balance";

describe("resolvePlanAmountCredits", () => {
  it("CYCLE and PLAN_UPGRADE grants feed the plan pile; TRIAL and TOPUP do not", () => {
    expect(
      resolvePlanAmountCredits({
        type: "GRANT",
        signedAmountCredits: 80,
        planBalanceCredits: 0,
        refType: "CYCLE",
      }),
    ).toBe(80);
    expect(
      resolvePlanAmountCredits({
        type: "GRANT",
        signedAmountCredits: 20,
        planBalanceCredits: 80,
        refType: "PLAN_UPGRADE",
      }),
    ).toBe(20);
    expect(
      resolvePlanAmountCredits({
        type: "GRANT",
        signedAmountCredits: 30,
        planBalanceCredits: 0,
        refType: "TRIAL",
      }),
    ).toBe(0);
    expect(
      resolvePlanAmountCredits({
        type: "TOPUP",
        signedAmountCredits: 100,
        planBalanceCredits: 0,
        refType: "STRIPE_TOPUP",
      }),
    ).toBe(0);
  });

  it("a debit takes plan first, then packs", () => {
    expect(
      resolvePlanAmountCredits({
        type: "DEBIT",
        signedAmountCredits: -4,
        planBalanceCredits: 10,
        refType: "EDIT_JOB",
      }),
    ).toBe(-4);
    expect(
      resolvePlanAmountCredits({
        type: "DEBIT",
        signedAmountCredits: -4,
        planBalanceCredits: 2,
        refType: "EDIT_JOB",
      }),
    ).toBe(-2);
  });

  it("expiry zeros only the leftover plan pile", () => {
    expect(
      resolvePlanAmountCredits({
        type: "EXPIRY",
        signedAmountCredits: -40,
        planBalanceCredits: 40,
        refType: "CYCLE",
      }),
    ).toBe(-40);
    expect(
      resolvePlanAmountCredits({
        type: "EXPIRY",
        signedAmountCredits: -100,
        planBalanceCredits: 40,
        refType: "CYCLE",
      }),
    ).toBe(-40);
  });
});

describe("refundPlanAmountCredits", () => {
  it("restores purchased leftover first (LIFO vs plan-first spend)", () => {
    // 10-credit mixed debit (4 plan + 6 pack) refunded 3 → 0 plan.
    expect(
      refundPlanAmountCredits({
        requestedCredits: 3,
        refundableCredits: 10,
        planRefundableCredits: 4,
      }),
    ).toBe(0);
    // Same debit refunded 8 → 2 plan (6 pack then 2 plan).
    expect(
      refundPlanAmountCredits({
        requestedCredits: 8,
        refundableCredits: 10,
        planRefundableCredits: 4,
      }),
    ).toBe(2);
  });
});

describe("nextPlanBalanceCredits", () => {
  it("clamps to [0, newBalance]", () => {
    expect(nextPlanBalanceCredits(10, -4, 20)).toBe(6);
    expect(nextPlanBalanceCredits(2, -4, 10)).toBe(0);
    expect(nextPlanBalanceCredits(10, 0, 6)).toBe(6);
  });
});
