/**
 * PATCH /api/brand/posts/[id]/override writes PlatformPost.manualEarningsOverride
 * — real per-video pay (see route.ts's docblock). An admin "viewing as" a
 * brand must not be able to move that brand's money, so this route must call
 * guardAdminImpersonation() — mirrors the pattern pinned in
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
    platformPost: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    campaign: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mocks.requireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH } from "@/app/api/brand/posts/[id]/override/route";

const BRAND_ID = "brand-1";

function params(id = "pp-1") {
  return { params: Promise.resolve({ id }) };
}
function req(body: unknown, id = "pp-1") {
  return new NextRequest(`http://localhost/api/brand/posts/${id}/override`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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
  const CREATOR_ID = "creator-1";
  // Shape required by guardBrandPost (app/api/brand/posts/_guard.ts): it
  // selects connectedAccount.userId/campaignId/campaign.brandId and
  // unifiedVideoLink.unifiedVideoId off this same query.
  mocks.prisma.platformPost.findUnique.mockResolvedValue({
    id: "pp-1",
    connectedAccount: {
      userId: CREATOR_ID,
      campaignId: "camp-1",
      campaign: { brandId: BRAND_ID },
    },
    unifiedVideoLink: null,
  });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
  mocks.prisma.campaign.findUnique.mockResolvedValue({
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
  });
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn(mocks.prisma),
  );
  mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 1 });
});

describe("PATCH /api/brand/posts/[id]/override — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this brand", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await PATCH(req({ override: 12 }), params());

    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await PATCH(req({ override: 12 }), params());

    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledTimes(1);
  });
});
