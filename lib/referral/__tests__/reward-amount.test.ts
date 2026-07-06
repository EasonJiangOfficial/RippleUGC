/**
 * Tests for tiered referrer reward resolution.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn((priceId: string) => {
    if (priceId.startsWith("price_pro")) return "PRO";
    if (priceId.startsWith("price_max")) return "MAX";
    return null;
  }),
}));

import { resolveReferrerRewardCents } from "@/lib/referral/reward-amount";

const SETTINGS = {
  referrerRewardCents: 2500,
  referrerRewardProCents: 2000,
  referrerRewardMaxCents: 3000,
};

describe("resolveReferrerRewardCents", () => {
  it("returns Pro reward for Pro price", () => {
    expect(resolveReferrerRewardCents(SETTINGS, "price_pro_monthly")).toBe(2000);
  });

  it("returns Max reward for Max price", () => {
    expect(resolveReferrerRewardCents(SETTINGS, "price_max_monthly")).toBe(3000);
  });

  it("falls back to legacy reward when plan unknown", () => {
    expect(resolveReferrerRewardCents(SETTINGS, "price_unknown")).toBe(2500);
    expect(resolveReferrerRewardCents(SETTINGS, null)).toBe(2500);
  });
});
