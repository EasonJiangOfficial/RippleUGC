/**
 * POST /api/campaigns/[id]/accounts — a tracking-only account binds to the
 * student's UGC deal exactly like a login account (owner 2026-11-03, D9).
 *
 * A tracking-only row (provider PUBLIC_HANDLE, added by username) is
 * token-less, like the retired PARTNER rows, but it is NOT a partner handle:
 * it takes no platform slot. The one-per-platform check stays for PARTNER and
 * Facebook only.
 *
 * Harness lifted from assign-platform-slot-409.test.ts in this directory.
 * SIM-VS-LIVE: Prisma is mocked; what is proven is the route's decision.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    connectedAccount: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: vi.fn().mockResolvedValue({ ok: true }),
  reconcileGroupInspiration: vi.fn().mockResolvedValue({ ok: true }),
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
  syncGroupInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
}));

import { POST } from "@/app/api/campaigns/[id]/accounts/route";

const CAMPAIGN = "camp-1";
const HANDLE = "acct-handle";

const handleRow = {
  id: HANDLE,
  userId: "student-1",
  platform: "INSTAGRAM",
  provider: "PUBLIC_HANDLE",
  username: "maya",
  accessToken: "",
  campaignId: null,
  disconnectedAt: null,
};

async function assign() {
  const res = await POST(
    new NextRequest(`http://test/api/campaigns/${CAMPAIGN}/accounts`, {
      method: "POST",
      body: JSON.stringify({ accountId: HANDLE }),
    }),
    { params: Promise.resolve({ id: CAMPAIGN }) },
  );
  return { res, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "student-1", error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN,
    userId: "student-1",
    brandId: null,
    masterCampaignId: null,
  });
  // A normal (not admin-controlled) deal for the bind guard.
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue(handleRow);
  mocks.prisma.connectedAccount.update.mockResolvedValue({
    id: HANDLE,
    platform: "INSTAGRAM",
    username: "maya",
    campaignId: CAMPAIGN,
  });
});

describe("a tracking-only account", () => {
  it("binds to the deal", async () => {
    const { res, body } = await assign();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ id: HANDLE, campaignId: CAMPAIGN });
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: HANDLE }, data: { campaignId: CAMPAIGN } }),
    );
  });

  it("takes no platform slot: a login Instagram already on the deal does not 409 it", async () => {
    mocks.prisma.connectedAccount.findFirst
      .mockReset()
      .mockResolvedValueOnce(handleRow)
      // If a slot query ran, it would find the student's login Instagram.
      .mockResolvedValue({ username: "maya.login" });
    const { res } = await assign();
    expect(res.status).toBe(200);
    // Only the ownership read ran; no same-platform occupant lookup.
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalledTimes(1);
  });

  it("is refused (403) on a brand-sponsored deal, and nothing is written", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN,
      userId: "student-1",
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
      masterCampaignId: "master-1",
    });
    const { res, body } = await assign();
    expect(res.status).toBe(403);
    expect(String(body.error)).toMatch(/brand-sponsored/);
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("binds to a community replica (brand org of type COMMUNITY)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN,
      userId: "student-1",
      brandId: "community-1",
      brand: { orgType: "COMMUNITY" },
      masterCampaignId: "master-1",
    });
    const { res } = await assign();
    expect(res.status).toBe(200);
  });

  it("still 404s an account that is not the student's", async () => {
    mocks.prisma.connectedAccount.findFirst.mockReset().mockResolvedValue(null);
    const { res } = await assign();
    expect(res.status).toBe(404);
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });
});

describe("the slot rule it skips still holds for a PARTNER row", () => {
  it("409s a PARTNER handle onto an occupied slot", async () => {
    mocks.prisma.connectedAccount.findFirst
      .mockReset()
      .mockResolvedValueOnce({ ...handleRow, provider: "PARTNER" })
      .mockResolvedValueOnce({ username: "old" });
    const { res } = await assign();
    expect(res.status).toBe(409);
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });
});
