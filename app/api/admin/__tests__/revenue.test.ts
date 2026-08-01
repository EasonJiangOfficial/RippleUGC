import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Price IDs come from env (no hardcoded IDs). Stub the env to the real
 * Stripe price IDs + re-import so PLANS resolves, then assert MRR. Pro is
 * $69/mo or $49/mo billed yearly; Max is $99/mo or $79/mo yearly.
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

  // Prices updated 2026-07-31 for the V2 restructure (Pro $129/mo, $107.50/mo
  // billed yearly; Max $349/mo, $290.83/mo yearly). A yearly subscription is
  // normalised to its per-month figure, which is why the yearly price ids map
  // to `yearlyMonthly` and not to the annual total.
  it("uses Stripe price IDs for monthly-equivalent subscription revenue", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_M })).toBe(129);
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: PRO_Y })).toBe(107.5);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_M })).toBe(349);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: MAX_Y })).toBe(290.83);
  });

  it("falls back to the user's current paid tier when legacy rows lack a price ID", () => {
    expect(monthlyRevenueForSubscription({ plan: "PRO", stripePriceId: null })).toBe(129);
    expect(monthlyRevenueForSubscription({ plan: "MAX", stripePriceId: null })).toBe(349);
    expect(monthlyRevenueForSubscription({ plan: "LITE", stripePriceId: null })).toBe(49);
    // FREE is an internal no-subscription state — it can never book revenue.
    expect(monthlyRevenueForSubscription({ plan: "FREE", stripePriceId: null })).toBe(0);
  });
});
