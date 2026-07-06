/**
 * Tests for referral checkout discount auto-apply.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  referralAttribution: { findUnique: vi.fn() },
  creatorReferralCode: { findUnique: vi.fn() },
}));

const settingsMock = vi.hoisted(() => ({
  isReferralProgramActive: vi.fn(),
  getReferralProgramSettings: vi.fn(),
}));

const promoMock = vi.hoisted(() => ({
  ensureReferrerStripePromotionCode: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/settings", () => settingsMock);
vi.mock("@/lib/referral/stripe-promotion-code", () => promoMock);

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
    stripePromotionCodeId: "promo_program",
    stripeCouponId: "coupon_123",
  });
  mockPrisma.referralAttribution.findUnique.mockResolvedValue({
    status: "SIGNED_UP",
    isSelfReferral: false,
    referralCodeId: "rc_1",
  });
  mockPrisma.creatorReferralCode.findUnique.mockResolvedValue({
    id: "rc_1",
    userId: "referrer-1",
    code: "katie",
    stripePromotionCodeId: "promo_katie",
  });
  promoMock.ensureReferrerStripePromotionCode.mockResolvedValue(null);
});

describe("getReferralCheckoutDiscounts", () => {
  it("uses per-referrer promotion code when present", async () => {
    const discounts = await getReferralCheckoutDiscounts("user-1");
    expect(discounts).toEqual([{ promotion_code: "promo_katie" }]);
  });

  it("lazy-provisions referrer promo when missing", async () => {
    mockPrisma.creatorReferralCode.findUnique.mockResolvedValue({
      id: "rc_1",
      userId: "referrer-1",
      code: "katie",
      stripePromotionCodeId: null,
    });
    promoMock.ensureReferrerStripePromotionCode.mockResolvedValue("promo_new");

    const discounts = await getReferralCheckoutDiscounts("user-1");
    expect(discounts).toEqual([{ promotion_code: "promo_new" }]);
    expect(promoMock.ensureReferrerStripePromotionCode).toHaveBeenCalled();
  });

  it("falls back to program promotion code when referrer has none", async () => {
    mockPrisma.creatorReferralCode.findUnique.mockResolvedValue(null);
    const discounts = await getReferralCheckoutDiscounts("user-1");
    expect(discounts).toEqual([{ promotion_code: "promo_program" }]);
  });

  it("falls back to coupon when no promotion codes", async () => {
    mockPrisma.creatorReferralCode.findUnique.mockResolvedValue(null);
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
      referralCodeId: "rc_1",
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
    expect(params.discounts).toEqual([{ promotion_code: "promo_katie" }]);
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
