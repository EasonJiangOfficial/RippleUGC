/**
 * POST /api/brand/payments creates a Payment row (a money obligation). An
 * admin "viewing as" a brand must not be able to move that brand's money, so
 * this route must call guardAdminImpersonation() — mirrors the pattern
 * pinned in app/api/pricing/decision/__tests__/decision-route-guards.test.ts
 * and app/api/pricing/decision/__tests__/lite.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandManager: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  blockIfCommunityOrg: vi.fn(),
  prisma: {
    // Read by `refuseHiddenNavFeature` (lib/org/nav-feature-guard.ts), which
    // POST calls before the impersonation guard. Not part of what this file
    // pins — stubbed to the visible/fail-open shape so the guard is a no-op.
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn() },
    brandMembership: { findFirst: vi.fn() },
    payment: { create: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: () => mocks.requireBrandManager(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (id: string) => mocks.blockIfCommunityOrg(id),
}));

import { POST } from "@/app/api/brand/payments/route";

const BRAND_ID = "brand-1";

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/payments", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_BODY = {
  creatorId: "creator-1",
  campaignId: "camp-1",
  amount: 125.5,
  method: "WISE",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandManager.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ hiddenNavItems: [] });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.blockIfCommunityOrg.mockResolvedValue(null);
  mocks.prisma.campaign.findFirst.mockResolvedValue({ id: "camp-1" });
  mocks.prisma.brandMembership.findFirst.mockResolvedValue({ id: "bm-1" });
  mocks.prisma.payment.findFirst.mockResolvedValue(null);
  mocks.prisma.payment.create.mockResolvedValue({
    id: "pay-1",
    ...VALID_BODY,
    currency: "USD",
    status: "PENDING",
    creator: null,
    campaign: { id: "camp-1", name: "Camp" },
  });
});

describe("POST /api/brand/payments — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this brand", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await POST(postReq(VALID_BODY));

    expect(res.status).toBe(403);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await POST(postReq(VALID_BODY));

    expect(res.status).toBe(201);
    expect(mocks.prisma.payment.create).toHaveBeenCalledTimes(1);
  });
});
