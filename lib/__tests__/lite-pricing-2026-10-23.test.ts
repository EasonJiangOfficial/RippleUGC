/**
 * THE NEW LITE PRICE, AND THE OLD LITE PRICE IDS THAT MUST KEEP RESOLVING.
 *
 * Owner, 2026-10-23: *"there should be a lite plan for $29"*. Yearly is $24 a
 * month billed $288 a year (the orchestrator's default). The 22 Lite
 * subscribers from before keep paying the old $49 / $528 prices (owner,
 * "1. A"), so a renewal on an OLD Lite price id must still map to LITE once
 * STRIPE_LITE_PRICE_MONTHLY / _YEARLY point at the new prices.
 *
 * No Stripe call: `lib/stripe.ts` reads price ids from env at import, so the
 * env is stubbed and the module re-imported.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ANNUAL_DISCOUNT_PERCENT_MAX, PRICING } from "@/lib/pricing-display";

describe("the Lite price (owner, 2026-10-23)", () => {
  it("is $29 a month, or $24 a month billed $288 a year", () => {
    expect(PRICING.lite).toEqual({
      monthly: 29,
      yearlyMonthly: 24,
      yearlyTotal: 288,
      annualDiscountPercent: 17,
    });
  });

  it("leaves Pro and Max at the restored prices", () => {
    expect(PRICING.pro).toMatchObject({ monthly: 69, yearlyMonthly: 49, yearlyTotal: 588 });
    expect(PRICING.max).toMatchObject({ monthly: 99, yearlyMonthly: 79, yearlyTotal: 948 });
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(29);
  });
});

const NEW_LITE_M = "price_lite_29_monthly";
const NEW_LITE_Y = "price_lite_288_yearly";
const OLD_LITE_M = "price_lite_49_monthly";
const OLD_LITE_Y = "price_lite_528_yearly";

async function planForPriceId() {
  vi.resetModules();
  return (await import("@/lib/stripe")).planForPriceId;
}

function stubCurrent() {
  vi.stubEnv("STRIPE_LITE_PRICE_MONTHLY", NEW_LITE_M);
  vi.stubEnv("STRIPE_LITE_PRICE_YEARLY", NEW_LITE_Y);
  vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_pro_m");
  vi.stubEnv("STRIPE_PRICE_YEARLY", "price_pro_y");
  vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", "price_max_m");
  vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", "price_max_y");
}

describe("planForPriceId maps BOTH the old and the new Lite price ids to LITE", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("new ids (STRIPE_LITE_PRICE_*) and old ids (STRIPE_PRICE_LEGACY_LITE_*) are all LITE", async () => {
    stubCurrent();
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE_MONTHLY", OLD_LITE_M);
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE_YEARLY", OLD_LITE_Y);
    const resolve = await planForPriceId();
    expect(resolve(NEW_LITE_M)).toBe("LITE");
    expect(resolve(NEW_LITE_Y)).toBe("LITE");
    expect(resolve(OLD_LITE_M)).toBe("LITE");
    expect(resolve(OLD_LITE_Y)).toBe("LITE");
  });

  it("the older CSV name STRIPE_PRICE_LEGACY_LITE still counts", async () => {
    stubCurrent();
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE", `${OLD_LITE_M}, ${OLD_LITE_Y}`);
    const resolve = await planForPriceId();
    expect(resolve(OLD_LITE_M)).toBe("LITE");
    expect(resolve(OLD_LITE_Y)).toBe("LITE");
  });

  it("a legacy Lite var cannot capture a Pro or Max id (PRO and MAX resolve first)", async () => {
    stubCurrent();
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE_MONTHLY", "price_pro_m");
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE_YEARLY", "price_max_y");
    const resolve = await planForPriceId();
    expect(resolve("price_pro_m")).toBe("PRO");
    expect(resolve("price_max_y")).toBe("MAX");
  });

  it("FAIL SAFE: with the legacy vars unset an old id is null, never another tier and never a throw", async () => {
    stubCurrent();
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE", "");
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE_MONTHLY", "");
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE_YEARLY", "");
    const resolve = await planForPriceId();
    // null is "not one of ours": the webhook and plan sync alert and write
    // nothing, so the subscriber stays on LITE (route-idempotency-lifecycle
    // pins the webhook half). The new ids are unaffected.
    expect(resolve(OLD_LITE_M)).toBeNull();
    expect(resolve(OLD_LITE_Y)).toBeNull();
    expect(resolve(NEW_LITE_M)).toBe("LITE");
    expect(resolve("")).toBeNull();
  });
});
