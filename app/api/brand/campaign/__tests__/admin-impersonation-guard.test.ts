/**
 * PATCH /api/brand/campaign writes the brand's single program campaign's pay
 * config (paymentPerVideo, cpmRate, retainerAmount, etc.). An admin "viewing
 * as" a brand must not be able to move that brand's money, so this route
 * must call guardAdminImpersonation() — mirrors the pattern pinned in
 * app/api/pricing/decision/__tests__/decision-route-guards.test.ts and
 * app/api/pricing/decision/__tests__/lite.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(async () => []),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 0 })),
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
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH } from "@/app/api/brand/campaign/route";

const BRAND_ID = "brand-1";
const CAMPAIGN_ID = "camp-1";

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/campaign", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  const campaignRow = {
    id: CAMPAIGN_ID,
    userId: BRAND_ID,
    brandId: BRAND_ID,
    name: "Program",
    paymentPerVideo: null,
    cpmRate: null,
    cpmTiers: null,
    tierEvaluationMode: "PER_VIDEO",
  };
  mocks.prisma.campaign.findUnique.mockResolvedValue(campaignRow);
  // getOrCreateBrandCampaign's "existing" lookup — resolving here short-
  // circuits the create fallback so `campaign` is never undefined.
  mocks.prisma.campaign.findFirst.mockResolvedValue(campaignRow);
  mocks.prisma.campaign.update.mockResolvedValue({});
  mocks.prisma.brandMembership.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.postTarget.aggregate.mockResolvedValue({ _sum: { viewCount: 0 } });
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });
});

describe("PATCH /api/brand/campaign — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this brand", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await PATCH(patchReq({ paymentPerVideo: 5 }));

    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await PATCH(patchReq({ paymentPerVideo: 5 }));

    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledTimes(1);
  });
});
