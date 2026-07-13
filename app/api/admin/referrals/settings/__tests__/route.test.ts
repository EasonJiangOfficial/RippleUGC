/**
 * Tests for GET/PATCH /api/admin/referrals/settings.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const settingsMock = vi.hoisted(() => ({
  getReferralProgramSettings: vi.fn(),
  invalidateReferralSettingsCache: vi.fn(),
}));
vi.mock("@/lib/referral/settings", () => ({
  getReferralProgramSettings: (...a: unknown[]) =>
    settingsMock.getReferralProgramSettings(...a),
  invalidateReferralSettingsCache: (...a: unknown[]) =>
    settingsMock.invalidateReferralSettingsCache(...a),
}));

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { referralProgramSettings: { upsert } },
}));

import { GET, PATCH } from "../route";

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
  updatedAt: new Date("2026-06-01T12:00:00.000Z"),
};

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: "admin-1",
    error: null,
  });

const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/referrals/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  settingsMock.getReferralProgramSettings.mockReset();
  settingsMock.invalidateReferralSettingsCache.mockReset();
  upsert.mockReset();
  settingsMock.getReferralProgramSettings.mockResolvedValue(defaultRow);
  upsert.mockImplementation(async (args: { update: Record<string, unknown> }) => ({
    ...defaultRow,
    ...args.update,
    updatedAt: defaultRow.updatedAt,
  }));
});

describe("GET /api/admin/referrals/settings — auth", () => {
  it("non-admin cannot read settings", async () => {
    asNonAdmin();
    const res = await GET(
      new NextRequest("http://localhost/api/admin/referrals/settings"),
    );
    expect(res.status).toBe(403);
    expect(settingsMock.getReferralProgramSettings).not.toHaveBeenCalled();
  });

  it("admin can read settings", async () => {
    asAdmin();
    const res = await GET(
      new NextRequest("http://localhost/api/admin/referrals/settings"),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.referrerRewardCents).toBe(2500);
  });
});

describe("PATCH /api/admin/referrals/settings — auth", () => {
  it("non-admin cannot update settings", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ enabled: true }), {});
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/referrals/settings — validation", () => {
  it("accepts valid partial update", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({
        enabled: true,
        referrerRewardCents: 5000,
        referrerRewardProCents: 2000,
        referrerRewardMaxCents: 3000,
        attributionWindowDays: 14,
        minWithdrawalCents: 2500,
        stripeCouponId: "coupon_abc",
        stripePromotionCodeId: null,
      }),
      {},
    );
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(settingsMock.invalidateReferralSettingsCache).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["referrerRewardCents too high", { referrerRewardCents: 100_001 }],
    ["referrerRewardCents negative", { referrerRewardCents: -1 }],
    ["attributionWindowDays too low", { attributionWindowDays: 0 }],
    ["attributionWindowDays too high", { attributionWindowDays: 91 }],
    ["minWithdrawalCents too low", { minWithdrawalCents: 499 }],
    ["minWithdrawalCents too high", { minWithdrawalCents: 100_001 }],
    ["stripeCouponId too long", { stripeCouponId: "x".repeat(256) }],
  ])("rejects %s", async (_name, body) => {
    asAdmin();
    const res = await PATCH(patchReq(body), {});
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });
});
