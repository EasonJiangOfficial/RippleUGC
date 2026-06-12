/**
 * PATCH /api/brand/campaign — auto pay-cycle anchor settings.
 *
 *  - payCycleAnchorDay (MONTHLY day-of-month) persists, accepts only 1-28
 *    (28 cap = the day exists in every month, February included),
 *  - payCycleAnchorWeekday (WEEKLY/BIWEEKLY weekday) persists, accepts only
 *    0-6 (JS getUTCDay convention),
 *  - both accept explicit null (clear back to legacy rolling cycles),
 *  - anchors are NOT propagated to creator-side campaign copies (only the
 *    brand's own program campaign drives autoCreatePayCycles),
 *  - GET returns the stored anchors (full-row spread in
 *    buildCampaignResponse).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  getOrCreateBrandCampaign: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    brandMembership: { count: vi.fn() },
    scheduledPost: { count: vi.fn() },
    postTarget: { aggregate: vi.fn() },
    payment: { aggregate: vi.fn() },
  },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mocks.requireBrandSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: (id: string) => mocks.getOrCreateBrandCampaign(id),
}));

import { GET, PATCH } from "@/app/api/brand/campaign/route";

const BRAND_ID = "brand-1";

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/campaign", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGN = {
  id: "camp-1",
  userId: BRAND_ID,
  name: "UGC Program",
  paymentPerVideo: new Prisma.Decimal(25),
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  payCycleFrequency: "MONTHLY",
  payCycleAnchorDay: 15,
  payCycleAnchorWeekday: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "BRAND",
  });
  mocks.getOrCreateBrandCampaign.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.update.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findUnique.mockResolvedValue(CAMPAIGN);
  mocks.prisma.brandMembership.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.postTarget.aggregate.mockResolvedValue({
    _sum: { viewCount: 0 },
  });
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: null } });
});

describe("PATCH /api/brand/campaign — anchor persistence", () => {
  it("persists a valid monthly anchor day with the frequency", async () => {
    const res = await PATCH(
      patchReq({ payCycleFrequency: "MONTHLY", payCycleAnchorDay: 15 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payCycleFrequency: "MONTHLY",
          payCycleAnchorDay: 15,
        }),
      }),
    );
  });

  it("persists a valid weekday anchor (0=Sunday and 6=Saturday both allowed)", async () => {
    for (const weekday of [0, 6]) {
      const res = await PATCH(
        patchReq({ payCycleFrequency: "WEEKLY", payCycleAnchorWeekday: weekday }),
      );
      expect(res.status).toBe(200);
    }
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payCycleAnchorWeekday: 6 }),
      }),
    );
  });

  it("accepts explicit null to clear an anchor (back to legacy rolling cycles)", async () => {
    const res = await PATCH(patchReq({ payCycleAnchorDay: null }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payCycleAnchorDay: null }),
      }),
    );
  });
});

describe("PATCH /api/brand/campaign — anchor validation", () => {
  it.each([0, 29, 31, -1, 1.5])(
    "rejects out-of-range monthly anchor day %s with 400",
    async (day) => {
      const res = await PATCH(patchReq({ payCycleAnchorDay: day }));
      expect(res.status).toBe(400);
      expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    },
  );

  it.each([7, -1, 2.5])(
    "rejects out-of-range weekday anchor %s with 400",
    async (weekday) => {
      const res = await PATCH(patchReq({ payCycleAnchorWeekday: weekday }));
      expect(res.status).toBe(400);
      expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    },
  );
});

describe("PATCH /api/brand/campaign — anchors stay on the brand campaign", () => {
  it("does not propagate anchors to creator-side campaign copies", async () => {
    const res = await PATCH(
      patchReq({ payCycleAnchorDay: 10, payCycleAnchorWeekday: 2 }),
    );
    expect(res.status).toBe(200);
    // Anchors are not in BRAND_CONTROLLED_KEYS — an anchors-only PATCH must
    // not touch creator copies at all.
    expect(mocks.prisma.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("still propagates payCycleFrequency (pre-existing behavior, unchanged)", async () => {
    const res = await PATCH(
      patchReq({ payCycleFrequency: "WEEKLY", payCycleAnchorWeekday: 1 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { payCycleFrequency: "WEEKLY" },
      }),
    );
  });
});

describe("GET /api/brand/campaign — anchors round-trip", () => {
  it("returns the stored anchor fields", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/brand/campaign"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.payCycleAnchorDay).toBe(15);
    expect(body.payCycleAnchorWeekday).toBeNull();
  });
});
