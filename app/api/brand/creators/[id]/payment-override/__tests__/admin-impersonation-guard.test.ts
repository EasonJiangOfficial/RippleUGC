/**
 * PUT/DELETE /api/brand/creators/[id]/payment-override write real per-creator
 * pay config (paymentPerVideo/cpmRate/etc — see route.ts's docblock: "this
 * writes a creator's paymentPerVideo / cpmRate — real money"). An admin
 * "viewing as" a brand must not be able to move that brand's money, so both
 * mutating verbs must call guardAdminImpersonation() — mirrors the pattern
 * pinned in app/api/pricing/decision/__tests__/decision-route-guards.test.ts
 * and app/api/pricing/decision/__tests__/lite.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandManager: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  prisma: {
    brandMembership: { findUnique: vi.fn() },
    creatorPaymentOverride: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: () => mocks.requireBrandManager(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { PUT, DELETE } from "@/app/api/brand/creators/[id]/payment-override/route";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CREATOR_ID }) };
}
function putReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/creators/x/payment-override", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandManager.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({
    id: CAMPAIGN_ID,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
  });
  mocks.prisma.creatorPaymentOverride.findUnique.mockResolvedValue(null);
  mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue({
    id: "ov-1",
    paymentPerVideo: 5,
  });
  mocks.prisma.creatorPaymentOverride.deleteMany.mockResolvedValue({ count: 1 });
});

describe("PUT /api/brand/creators/[id]/payment-override — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this brand", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await PUT(putReq({ paymentPerVideo: 5 }), params());

    expect(res.status).toBe(403);
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await PUT(putReq({ paymentPerVideo: 5 }), params());

    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE /api/brand/creators/[id]/payment-override — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this brand", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await DELETE(new NextRequest("http://localhost/x"), params());

    expect(res.status).toBe(403);
    expect(mocks.prisma.creatorPaymentOverride.deleteMany).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await DELETE(new NextRequest("http://localhost/x"), params());

    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.deleteMany).toHaveBeenCalledTimes(1);
  });
});
