/**
 * The floor that stops a credit pack being sold at a loss.
 *
 * Owner, 2026-09-06: *"there shuold never be a case where credits give me
 * negative margin how is that possible"*.
 *
 * Every expectation here is DERIVED from the same constants the product uses.
 * A literal 87.5 or 12.5% would keep passing after the editor rate moved, which
 * is precisely the class of drift that created the defect.
 */
import { describe, it, expect } from "vitest";
import {
  minimumSellablePackCents,
  packPriceLosesMoney,
  worstRedemptionCostCentsPerCredit,
  STRIPE_PERCENT_FEE,
  STRIPE_FIXED_FEE_CENTS,
} from "@/lib/credits/pack-floor";
import { priceCredits } from "@/lib/credits/rates";
import { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/earnings";
import { CREDIT_CENTS } from "@/lib/credits/cash-value";
import { CREDIT_PACKS } from "@/lib/credits/packs";

describe("what a credit costs when it is redeemed", () => {
  it("is the editor's pay divided by what an edit charges", () => {
    expect(worstRedemptionCostCentsPerCredit()).toBe(
      EDITOR_PAY_RATE_CENTS_V3 / priceCredits("EDIT"),
    );
  });

  it("is BELOW face value, or the product sells credits at a loss before any discount", () => {
    // This is the 12.5% editing margin, stated as an inequality so it survives a
    // rate change. If it ever inverts, the packs are the least of the problem.
    expect(worstRedemptionCostCentsPerCredit()).toBeLessThan(CREDIT_CENTS);
  });
});

describe("the minimum sellable price", () => {
  it("covers the redemption cost AND Stripe's fee, never just the cost", () => {
    const credits = 750;
    const floor = minimumSellablePackCents(credits);
    const net = floor * (1 - STRIPE_PERCENT_FEE) - STRIPE_FIXED_FEE_CENTS;
    expect(net).toBeGreaterThanOrEqual(credits * worstRedemptionCostCentsPerCredit());
  });

  it("rounds UP, because rounding down reintroduces the defect", () => {
    const credits = 300;
    const floor = minimumSellablePackCents(credits);
    expect(Number.isInteger(floor)).toBe(true);
    const oneCentLess = floor - 1;
    const net = oneCentLess * (1 - STRIPE_PERCENT_FEE) - STRIPE_FIXED_FEE_CENTS;
    expect(net).toBeLessThan(credits * worstRedemptionCostCentsPerCredit());
  });

  it("scales with the pack, so a bigger pack cannot hide a bigger loss", () => {
    expect(minimumSellablePackCents(1800)).toBeGreaterThan(
      minimumSellablePackCents(750),
    );
  });

  it("refuses a nonsense pack size rather than inventing a floor", () => {
    expect(minimumSellablePackCents(0)).toBe(0);
    expect(minimumSellablePackCents(-5)).toBe(0);
    expect(minimumSellablePackCents(Number.NaN)).toBe(0);
  });
});

describe("the prices that were actually live on 2026-09-06", () => {
  /**
   * ⛳ THE REGRESSION, WITH THE REAL NUMBERS. These are the amounts read from
   * live Stripe the day the owner asked. Three of the five lost money. They are
   * pinned as a table rather than a sentence so the arithmetic is checkable by
   * anyone reading this later.
   */
  const LIVE_ON_THE_DAY: Record<string, { credits: number; cents: number; lost: boolean }> = {
    refill: { credits: 25, cents: 2500, lost: false },
    starter: { credits: 100, cents: 9500, lost: false },
    creator: { credits: 300, cents: 27000, lost: true },
    studio: { credits: 750, cents: 63700, lost: true },
    agency: { credits: 1800, cents: 144000, lost: true },
  };

  it.each(Object.entries(LIVE_ON_THE_DAY))(
    "%s is judged correctly by the floor",
    (_id, { credits, cents, lost }) => {
      expect(packPriceLosesMoney(credits, cents)).toBe(lost);
    },
  );

  it("the corrected ladder clears the floor on every pack", () => {
    // Option A, chosen by the owner: cap the discount instead of repricing
    // editing. Refill and Starter already cleared and were left alone.
    const CORRECTED: Record<string, number> = {
      refill: 2500,
      starter: 9500,
      creator: 28200,
      studio: 69800,
      agency: 165600,
    };
    for (const pack of CREDIT_PACKS) {
      const cents = CORRECTED[pack.id];
      expect(cents, `${pack.id} missing from the corrected ladder`).toBeDefined();
      expect(
        packPriceLosesMoney(pack.credits, cents),
        `${pack.id} at ${cents}c for ${pack.credits} credits is below the floor of ` +
          `${minimumSellablePackCents(pack.credits)}c`,
      ).toBe(false);
    }
  });
});
