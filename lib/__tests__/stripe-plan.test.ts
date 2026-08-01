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

/**
 * ⚠️ THE RETIRED ULTRA PRICE IDS ARE THE POINT OF THIS BLOCK (spec Q17).
 *
 * ULTRA was operator-granted, but the Stripe product and its price ids still
 * exist — and `STRIPE_ULTRA_PRICE_ID` / `STRIPE_ULTRA_YEARLY_PRICE_ID` may still
 * be SET in the deployed environment long after the tier is gone. This block
 * used to assert those ids mapping to "ULTRA"; the mapping is now removed from
 * the code, so a renewal on a retired Ultra price is an UNMAPPED id.
 *
 * That is the deliberate outcome, not an oversight: an unmapped id alerts and
 * leaves the row alone, whereas a mapping to a deleted tier would try to write a
 * plan value nothing downstream can represent. `planForPriceId` reads those env
 * vars NOWHERE now — this pins that, so re-adding a read is a visible change and
 * not something that creeps back with a copy-pasted price constant.
 */
describe("retired ULTRA price ids map to NOTHING", () => {
  let planForPriceId: (id: string) => "LITE" | "PRO" | "MAX" | null;
  const RETIRED_ULTRA_M = "price_test_ultra_monthly";
  const RETIRED_ULTRA_Y = "price_test_ultra_yearly";

  beforeAll(async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_test_pro_monthly");
    vi.stubEnv("STRIPE_PRICE_YEARLY", "price_test_pro_yearly");
    vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", "price_test_max_monthly");
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", "price_test_max_yearly");
    // Deliberately SET, exactly as a stale production env still is.
    vi.stubEnv("STRIPE_ULTRA_PRICE_ID", RETIRED_ULTRA_M);
    vi.stubEnv("STRIPE_ULTRA_YEARLY_PRICE_ID", RETIRED_ULTRA_Y);
    vi.resetModules();
    ({ planForPriceId } = await import("@/lib/stripe"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("returns null for a still-configured Ultra price id", () => {
    expect(planForPriceId(RETIRED_ULTRA_M)).toBeNull();
    expect(planForPriceId(RETIRED_ULTRA_Y)).toBeNull();
  });

  it("leaves the SELLABLE tiers working (so the nulls above are not vacuous)", () => {
    expect(planForPriceId("price_test_pro_monthly")).toBe("PRO");
    expect(planForPriceId("price_test_max_monthly")).toBe("MAX");
    expect(planForPriceId("price_unknown")).toBeNull();
    expect(planForPriceId("")).toBeNull();
  });
});
