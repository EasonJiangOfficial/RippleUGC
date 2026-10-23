/**
 * POST /api/brand/campaigns creates a campaign with pay config
 * (paymentPerVideo, viewBonuses). An admin "viewing as" a brand must not be
 * able to move that brand's money, so this route must call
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
    campaign: { findFirst: vi.fn(), create: vi.fn() },
  },
  createId: vi.fn(() => "abcdefgh12345"),
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mocks.requireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));

import { POST } from "@/app/api/brand/campaigns/route";

const BRAND_ID = "brand-1";

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/campaigns", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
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
  mocks.prisma.campaign.findFirst.mockResolvedValue(null);
  mocks.prisma.campaign.create.mockResolvedValue({
    id: "camp-new",
    name: "New Campaign",
    paymentPerVideo: null,
    inviteCode: "abcdefgh",
  });
});

describe("POST /api/brand/campaigns — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this brand", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await POST(postReq({ name: "New Campaign", paymentPerVideo: 5 }));

    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.create).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await POST(postReq({ name: "New Campaign", paymentPerVideo: 5 }));

    expect(res.status).toBe(201);
    expect(mocks.prisma.campaign.create).toHaveBeenCalledTimes(1);
  });
});
