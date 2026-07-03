/**
 * isWarmupPriceId — the webhook's routing predicate that separates the warmup
 * ADD-ON price from plan prices. Money-sensitive: a false positive would route a
 * plan renewal into the entitlement path (and vice-versa). Env-driven; ids are
 * read at module eval, so we set env BEFORE a dynamic import.
 */
import { describe, it, expect, beforeAll } from "vitest";

let isWarmupPriceId: (p: string | null | undefined) => boolean;
let planForPriceId: (p: string) => string | null;

beforeAll(async () => {
  process.env.STRIPE_WARMUP_PRICE_ID = "price_warmup_monthly";
  process.env.STRIPE_WARMUP_YEARLY_PRICE_ID = "price_warmup_yearly";
  process.env.STRIPE_WARMUP_PRICE_LEGACY = "price_warmup_legacy1, price_warmup_legacy2";
  // Plan prices — must NOT be mistaken for warmup.
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_monthly";
  const mod = await import("@/lib/stripe");
  isWarmupPriceId = mod.isWarmupPriceId;
  planForPriceId = mod.planForPriceId;
});

describe("isWarmupPriceId", () => {
  it("matches the monthly, yearly and legacy warmup price ids", () => {
    expect(isWarmupPriceId("price_warmup_monthly")).toBe(true);
    expect(isWarmupPriceId("price_warmup_yearly")).toBe(true);
    expect(isWarmupPriceId("price_warmup_legacy1")).toBe(true);
    expect(isWarmupPriceId("price_warmup_legacy2")).toBe(true);
  });

  it("does NOT match a plan price (no cross-contamination)", () => {
    expect(isWarmupPriceId("price_pro_monthly")).toBe(false);
    // and a plan price is never seen as warmup by the plan mapper either
    expect(planForPriceId("price_warmup_monthly")).toBeNull();
  });

  it("empty / null / unknown ids never match (empty env can't match a real price)", () => {
    expect(isWarmupPriceId("")).toBe(false);
    expect(isWarmupPriceId(null)).toBe(false);
    expect(isWarmupPriceId(undefined)).toBe(false);
    expect(isWarmupPriceId("price_random")).toBe(false);
  });
});
