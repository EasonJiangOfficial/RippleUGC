import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Price IDs come from env (no hardcoded IDs in lib/stripe.ts). PLANS reads
 * the env at module load, so we stub the env + re-import the module fresh
 * before asserting the price-id -> plan mapping.
 */
describe("planForPriceId", () => {
  let planForPriceId: (id: string) => "LITE" | "PRO" | "MAX" | null;

  const PRO_M = "price_test_pro_monthly";
  const PRO_Y = "price_test_pro_yearly";
  const MAX_M = "price_test_max_monthly";
  const MAX_Y = "price_test_max_yearly";

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", PRO_M);
    vi.stubEnv("STRIPE_PRICE_YEARLY", PRO_Y);
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", MAX_M);
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", MAX_Y);
    vi.resetModules();
    ({ planForPriceId } = await import("@/lib/stripe"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("maps each SELLABLE tier's price IDs to its plan", () => {
    expect(planForPriceId(PRO_M)).toBe("PRO");
    expect(planForPriceId(PRO_Y)).toBe("PRO");
    expect(planForPriceId(MAX_M)).toBe("MAX");
    expect(planForPriceId(MAX_Y)).toBe("MAX");
  });

  it("returns null for unknown or empty price IDs", () => {
    expect(planForPriceId("price_unknown")).toBeNull();
    expect(planForPriceId("")).toBeNull();
  });
});
