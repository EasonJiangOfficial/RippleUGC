import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Price IDs come from env (no hardcoded IDs in lib/stripe.ts). PLANS reads
 * the env at module load, so we stub the env + re-import the module fresh
 * before asserting the price-id -> plan mapping.
 */
describe("planForPriceId", () => {
  let planForPriceId: (id: string) => "PRO" | "MAX" | "ULTRA" | null;

  const PRO_M = "price_test_pro_monthly";
  const PRO_Y = "price_test_pro_yearly";
  const MAX_M = "price_test_max_monthly";
  const MAX_Y = "price_test_max_yearly";
  const ULTRA_M = "price_test_ultra_monthly";
  const ULTRA_Y = "price_test_ultra_yearly";

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", PRO_M);
    vi.stubEnv("STRIPE_PRICE_YEARLY", PRO_Y);
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", MAX_M);
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", MAX_Y);
    vi.stubEnv("STRIPE_ULTRA_PRICE_ID", ULTRA_M);
    vi.stubEnv("STRIPE_ULTRA_YEARLY_PRICE_ID", ULTRA_Y);
    vi.resetModules();
    ({ planForPriceId } = await import("@/lib/stripe"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("maps each tier's price IDs to its plan", () => {
    expect(planForPriceId(PRO_M)).toBe("PRO");
    expect(planForPriceId(PRO_Y)).toBe("PRO");
    expect(planForPriceId(MAX_M)).toBe("MAX");
    expect(planForPriceId(MAX_Y)).toBe("MAX");
    expect(planForPriceId(ULTRA_M)).toBe("ULTRA");
    expect(planForPriceId(ULTRA_Y)).toBe("ULTRA");
  });

  it("returns null for unknown or empty price IDs", () => {
    expect(planForPriceId("price_unknown")).toBeNull();
    expect(planForPriceId("")).toBeNull();
  });
});

/**
 * ULTRA is operator-granted and its price envs are usually UNSET. An unset
 * (empty-string) env id must never map a real Stripe price to ULTRA — the
 * empty-id guard in planForPriceId is what keeps "" from matching.
 */
describe("planForPriceId with Ultra envs unset", () => {
  let planForPriceId: (id: string) => "PRO" | "MAX" | "ULTRA" | null;

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_test_pro_monthly");
    vi.stubEnv("STRIPE_PRICE_YEARLY", "price_test_pro_yearly");
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", "price_test_max_monthly");
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", "price_test_max_yearly");
    vi.stubEnv("STRIPE_ULTRA_PRICE_ID", "");
    vi.stubEnv("STRIPE_ULTRA_YEARLY_PRICE_ID", "");
    vi.resetModules();
    ({ planForPriceId } = await import("@/lib/stripe"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("never maps any price id to ULTRA", () => {
    expect(planForPriceId("price_unknown")).toBeNull();
    expect(planForPriceId("")).toBeNull();
    expect(planForPriceId("price_test_pro_monthly")).toBe("PRO");
  });
});
