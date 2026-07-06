/**
 * Tests for referral checkout discount auto-apply.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  referralAttribution: { findUnique: vi.fn() },
}));

const settingsMock = vi.hoisted(() => ({
  isReferralProgramActive: vi.fn(),
  getReferralProgramSettings: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/settings", () => settingsMock);

import {
  applyReferralDiscountToCheckoutSessionParams,
  getReferralCheckoutDiscounts,
} from "@/lib/referral/checkout-discount";

const BASE_PARAMS = {
  customer: "cus_1",
  mode: "subscription" as const,
  allow_promotion_codes: true,
  line_items: [{ price: "price_1", quantity: 1 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  settingsMock.isReferralProgramActive.mockResolvedValue(true);
  settingsMock.getReferralProgramSettings.mockResolvedValue({
    stripePromotionCodeId: "promo_123",
    stripeCouponId: "coupon_123",
  });
  mockPrisma.referralAttribution.findUnique.mockResolvedValue({
    status: "SIGNED_UP",
    isSelfReferral: false,
  });
});

describe("getReferralCheckoutDiscounts", () => {
  it("returns promotion code when configured", async () => {
    const discounts = await getReferralCheckoutDiscounts("user-1");
    expect(discounts).toEqual([{ promotion_code: "promo_123" }]);
  });

  it("falls back to coupon when no promotion code", async () => {
    settingsMock.getReferralProgramSettings.mockResolvedValue({
      stripePromotionCodeId: null,
      stripeCouponId: "coupon_abc",
    });
    const discounts = await getReferralCheckoutDiscounts("user-1");
    expect(discounts).toEqual([{ coupon: "coupon_abc" }]);
  });

  it("returns undefined when program inactive", async () => {
    settingsMock.isReferralProgramActive.mockResolvedValue(false);
    expect(await getReferralCheckoutDiscounts("user-1")).toBeUndefined();
  });

  it("returns undefined for self-referral", async () => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue({
      status: "SIGNED_UP",
      isSelfReferral: true,
    });
    expect(await getReferralCheckoutDiscounts("user-1")).toBeUndefined();
  });
});

describe("applyReferralDiscountToCheckoutSessionParams", () => {
  it("omits allow_promotion_codes when discount applied", async () => {
    const params = await applyReferralDiscountToCheckoutSessionParams(
      "user-1",
      BASE_PARAMS,
    );
    expect(params.discounts).toEqual([{ promotion_code: "promo_123" }]);
    expect(params).not.toHaveProperty("allow_promotion_codes");
  });

  it("keeps allow_promotion_codes when no referral discount", async () => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue(null);
    const params = await applyReferralDiscountToCheckoutSessionParams(
      "user-1",
      BASE_PARAMS,
    );
    expect(params.allow_promotion_codes).toBe(true);
    expect(params.discounts).toBeUndefined();
  });
});
