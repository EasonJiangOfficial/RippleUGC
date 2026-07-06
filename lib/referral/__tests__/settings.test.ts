/**
 * Tests for referral program settings helpers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  referralProgramSettings: { upsert: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  getReferralProgramSettings,
  invalidateReferralSettingsCache,
  isReferralProgramActiveSync,
} from "@/lib/referral/settings";

const defaultRow = {
  id: "default",
  enabled: false,
  referrerRewardCents: 2500,
  referrerRewardProCents: 2000,
  referrerRewardMaxCents: 3000,
  attributionWindowDays: 30,
  minWithdrawalCents: 2000,
  stripeCouponId: null,
  stripePromotionCodeId: null,
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  invalidateReferralSettingsCache();
  mockPrisma.referralProgramSettings.upsert.mockResolvedValue(defaultRow);
});

describe("getReferralProgramSettings", () => {
  it("upserts default row when missing", async () => {
    const row = await getReferralProgramSettings();
    expect(row.id).toBe("default");
    expect(mockPrisma.referralProgramSettings.upsert).toHaveBeenCalledWith({
      where: { id: "default" },
      update: {},
      create: { id: "default" },
    });
  });

  it("caches result until invalidated", async () => {
    await getReferralProgramSettings();
    await getReferralProgramSettings();
    expect(mockPrisma.referralProgramSettings.upsert).toHaveBeenCalledTimes(1);

    invalidateReferralSettingsCache();
    await getReferralProgramSettings();
    expect(mockPrisma.referralProgramSettings.upsert).toHaveBeenCalledTimes(2);
  });
});

describe("isReferralProgramActiveSync", () => {
  it("requires both flag and admin toggle", () => {
    expect(isReferralProgramActiveSync(true, true)).toBe(true);
    expect(isReferralProgramActiveSync(true, false)).toBe(false);
    expect(isReferralProgramActiveSync(false, true)).toBe(false);
    expect(isReferralProgramActiveSync(false, false)).toBe(false);
  });
});
