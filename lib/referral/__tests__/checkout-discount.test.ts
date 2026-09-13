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
  it("returns no checkout discount even when a legacy per-referrer promo exists", async () => {
    const discounts = await getReferralCheckoutDiscounts("user-1");
    expect(discounts).toBeUndefined();
    expect(promoMock.ensureReferrerStripePromotionCode).not.toHaveBeenCalled();
  });
});

describe("applyReferralDiscountToCheckoutSessionParams", () => {
  it.each(["month", "year"])("does not attach a referral coupon to %s checkout", async cadence => {
    const base = { ...BASE_PARAMS, metadata: { cadence } };
    await expect(applyReferralDiscountToCheckoutSessionParams("user-1", base)).resolves.toBe(base);
  });

  it("preserves an unrelated checkout discount exactly", async () => {
    const base = { ...BASE_PARAMS, allow_promotion_codes: undefined, discounts: [{ coupon: "coupon_loyalty" }] };
    await expect(applyReferralDiscountToCheckoutSessionParams("user-1", base)).resolves.toBe(base);
  });
});
