/**
 * Tests for per-creator Stripe promotion code provisioning.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  creatorReferralCode: { update: vi.fn() },
}));

const settingsMock = vi.hoisted(() => ({
  getReferralProgramSettings: vi.fn(),
}));

const stripeMock = vi.hoisted(() => ({
  promotionCodes: {
    create: vi.fn(),
    list: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/settings", () => settingsMock);
vi.mock("@/lib/stripe", () => ({ stripe: stripeMock }));

import {
  ensureReferrerStripePromotionCode,
  toStripePromotionCodeValue,
} from "@/lib/referral/stripe-promotion-code";

const CODE_ROW = {
  id: "rc_1",
  userId: "u1",
  code: "Jane-Doe!",
  stripePromotionCodeId: null as string | null,
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  settingsMock.getReferralProgramSettings.mockResolvedValue({
    stripeCouponId: "coupon_base",
  });
  stripeMock.promotionCodes.create.mockResolvedValue({ id: "promo_new" });
  stripeMock.promotionCodes.list.mockResolvedValue({ data: [] });
  mockPrisma.creatorReferralCode.update.mockResolvedValue({});
});

describe("toStripePromotionCodeValue", () => {
  it("sanitizes to lowercase alphanumeric with hyphens", () => {
    expect(toStripePromotionCodeValue("Jane-Doe!")).toBe("jane-doe");
  });
});

describe("ensureReferrerStripePromotionCode", () => {
  it("returns existing promo id without calling Stripe", async () => {
    const result = await ensureReferrerStripePromotionCode({
      ...CODE_ROW,
      stripePromotionCodeId: "promo_existing",
    });
    expect(result).toBe("promo_existing");
    expect(stripeMock.promotionCodes.create).not.toHaveBeenCalled();
  });

  it("creates Stripe promotion code from program coupon", async () => {
    const result = await ensureReferrerStripePromotionCode(CODE_ROW);
    expect(result).toBe("promo_new");
    expect(stripeMock.promotionCodes.create).toHaveBeenCalledWith({
      promotion: { type: "coupon", coupon: "coupon_base" },
      code: "jane-doe",
      metadata: {
        referralCodeId: "rc_1",
        userId: "u1",
        source: "ripple_referral",
      },
    });
    expect(mockPrisma.creatorReferralCode.update).toHaveBeenCalledWith({
      where: { id: "rc_1" },
      data: { stripePromotionCodeId: "promo_new" },
    });
  });

  it("returns null when coupon is not configured", async () => {
    settingsMock.getReferralProgramSettings.mockResolvedValue({
      stripeCouponId: null,
    });
    expect(await ensureReferrerStripePromotionCode(CODE_ROW)).toBeNull();
  });
});
