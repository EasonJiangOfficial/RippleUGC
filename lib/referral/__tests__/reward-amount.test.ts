/**
 * Tests for tiered referrer reward resolution.
 */
import { describe, expect, it } from "vitest";
import { vi } from "vitest";

vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn((priceId: string) => {
    if (priceId.startsWith("price_lite")) return "LITE";
    if (priceId.startsWith("price_pro")) return "PRO";
    if (priceId.startsWith("price_max")) return "MAX";
    return null;
  }),
}));

import { resolveReferrerRewardCents } from "@/lib/referral/reward-amount";

const SETTINGS = {
  referrerRewardCents: 500,
  referrerRewardLiteCents: 500,
  referrerRewardProCents: 1500,
  referrerRewardMaxCents: 3000,
};

describe("resolveReferrerRewardCents", () => {
  // ⚠️ REWRITTEN 2026-09-03. The Lite case did not exist, because LITE did not
  // exist when this file was written. Owner 2026-09-03: "make sure the referal
  // system works with the new plans and works in general". The Pro, Max and
  // unknown-price assertions below are unchanged.
  it("returns Lite reward for Lite price", () => {
    expect(resolveReferrerRewardCents(SETTINGS, "price_lite_monthly")).toBe(
      500,
    );
    expect(resolveReferrerRewardCents(SETTINGS, "price_lite_yearly")).toBe(
      500,
    );
  });

  it.each(["monthly", "yearly"])("returns Pro reward for Pro %s price", cadence => {
    expect(resolveReferrerRewardCents(SETTINGS, `price_pro_${cadence}`)).toBe(1500);
  });

  it.each(["monthly", "yearly"])("returns Max reward for Max %s price", cadence => {
    expect(resolveReferrerRewardCents(SETTINGS, `price_max_${cadence}`)).toBe(3000);
  });

  it("falls back to legacy reward when plan unknown", () => {
    expect(resolveReferrerRewardCents(SETTINGS, "price_unknown")).toBe(500);
    expect(resolveReferrerRewardCents(SETTINGS, null)).toBe(500);
    expect(resolveReferrerRewardCents(SETTINGS, undefined)).toBe(500);
    expect(resolveReferrerRewardCents(SETTINGS, "")).toBe(500);
  });

  // THE BUG THIS FILE NOW GUARDS. Before the LITE branch existed, a $49 Lite
  // conversion fell through to the legacy fallback. Every SELLABLE tier must resolve to its OWN setting,
  // never to the unknown-price fallback.
  it("maps every sellable tier to its configured cash amount", () => {
    expect(["price_lite_monthly", "price_pro_monthly", "price_max_monthly"].map(
      priceId => resolveReferrerRewardCents(SETTINGS, priceId),
    )).toEqual([500, 1500, 3000]);
  });

  it("keeps the reward monotonic with plan price (Lite < Pro < Max)", () => {
    const lite = resolveReferrerRewardCents(SETTINGS, "price_lite_monthly");
    const pro = resolveReferrerRewardCents(SETTINGS, "price_pro_monthly");
    const max = resolveReferrerRewardCents(SETTINGS, "price_max_monthly");
    expect(lite).toBeLessThan(pro);
    expect(pro).toBeLessThan(max);
  });
});
