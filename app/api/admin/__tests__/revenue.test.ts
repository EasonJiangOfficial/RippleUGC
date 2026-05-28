import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Price IDs come from env (no hardcoded IDs). Stub the env to the real
 * Stripe price IDs + re-import so PLANS resolves, then assert MRR. Pro is a
 * flat $29/mo (monthly === yearly effective); Max is $49/mo or $39/mo yearly.
 */
describe("admin revenue MRR calculation", () => {
  let monthlyRevenueForSubscription: (u: {
    plan: string;
    stripePriceId: string | null;
  }) => number;

  const PRO_M = "price_1TbxdfFDeEerKtlLamF2v0dA";
  const PRO_Y = "price_1TbxdfFDeEerKtlLwFofFweL";
  const MAX_M = "price_1Tbxf1FDeEerKtlLQs4LA7Sg";
  const MAX_Y = "price_1TbxfTFDeEerKtlLef8Em4Lj";

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", PRO_M);
    vi.stubEnv("STRIPE_PRICE_YEARLY", PRO_Y);
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", MAX_M);
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", MAX_Y);
    vi.resetModules();
    ({ monthlyRevenueForSubscription } = await import("../route"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("uses Stripe price IDs for monthly-equivalent subscription revenue", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_M })).toBe(29);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_Y })).toBe(29);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_M })).toBe(49);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_Y })).toBe(39);
  });

  it("falls back to the user's current paid tier when legacy rows lack a price ID", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: null })).toBe(29);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: null })).toBe(49);
    expect(monthlyRevenueForSubscription({ plan: "FREE", stripePriceId: null })).toBe(0);
  });
});
