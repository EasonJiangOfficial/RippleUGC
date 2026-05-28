import { describe, expect, it } from "vitest";

import { monthlyRevenueForSubscription } from "../route";

describe("admin revenue MRR calculation", () => {
  it("uses Stripe price IDs for monthly-equivalent subscription revenue", () => {
    expect(
      monthlyRevenueForSubscription({
        plan: "PRO",
        stripePriceId: "price_1TbxdfFDeEerKtlLamF2v0dA",
      }),
    ).toBe(29);
    expect(
      monthlyRevenueForSubscription({
        plan: "PRO",
        stripePriceId: "price_1TbxdfFDeEerKtlLwFofFweL",
      }),
    ).toBe(23);
    expect(
      monthlyRevenueForSubscription({
        plan: "MAX",
        stripePriceId: "price_1Tbxf1FDeEerKtlLQs4LA7Sg",
      }),
    ).toBe(49);
    expect(
      monthlyRevenueForSubscription({
        plan: "MAX",
        stripePriceId: "price_1TbxfTFDeEerKtlLef8Em4Lj",
      }),
    ).toBe(39);
  });

  it("falls back to the user's current paid tier when legacy rows lack a price ID", () => {
    expect(
      monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: null }),
    ).toBe(29);
    expect(
      monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: null }),
    ).toBe(49);
    expect(
      monthlyRevenueForSubscription({ plan: "FREE", stripePriceId: null }),
    ).toBe(0);
  });
});
