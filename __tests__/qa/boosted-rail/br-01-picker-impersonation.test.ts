/**
 * boosted-rail-01 — POST /api/campaigns/boosted-picker has no guardAdminImpersonation.
 * Black-box repro: admin act-as a creator, POST {boostIds:[<creator campaign>]} → 200 and the
 * campaign flips to BOOSTED (one-way for the creator). The sibling POST /api/campaigns/[id]/boost
 * refuses with 403 under the same cookie. This test mirrors __tests__/api/campaign-boost-impersonation.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async () => ({ userId: "creator-1", plan: "MAX", trialFunded: false, creditMetered: true, error: null })),
);
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequireCreatorWithPlan(),
}));
const mockGuard = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () =>
    NextResponse.json({ error: "impersonating" }, { status: 403 }),
  ),
);
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: () => mockGuard() }));
const mockBoostCampaign = vi.hoisted(() => vi.fn(async (_arg: unknown) => ({ ok: true, campaignId: "c1" })));
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (arg: unknown) => mockBoostCampaign(arg),
  isBoostedBillingUnavailable: () => false,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) } },
}));

const route = await import("@/app/api/campaigns/boosted-picker/route");

beforeEach(() => vi.clearAllMocks());

describe("boosted-rail-01: the picker must refuse an admin act-as session like its sibling", () => {
  it("returns 403 and never calls boostCampaign while impersonating", async () => {
    const req = new NextRequest("http://localhost/api/campaigns/boosted-picker", {
      method: "POST",
      body: JSON.stringify({ boostIds: ["c1"] }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.POST(req);
    expect(res.status).toBe(403);
    expect(mockGuard).toHaveBeenCalled();
    expect(mockBoostCampaign).not.toHaveBeenCalled();
  });
});
