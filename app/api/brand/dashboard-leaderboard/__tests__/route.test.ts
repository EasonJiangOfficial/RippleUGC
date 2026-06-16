/**
 * Route tests for GET /api/brand/dashboard-leaderboard — the brand-scoped,
 * windowed dashboard leaderboard that includes accrued earnings.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  payCycle: { findFirst: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/brand/dashboard-leaderboard/route";

const BRAND = "brand-1";
const CYCLE_START = new Date("2026-02-01T00:00:00Z");
const CYCLE_END = new Date("2026-02-14T23:59:59.999Z");

function req(qs = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/dashboard-leaderboard${qs}`,
  );
}

function viewPost(userId: string, views: number) {
  return {
    viewCount: views,
    connectedAccount: { userId },
    unifiedVideoLink: null,
  };
}

function memberCampaign() {
  return {
    userId: "creator-a",
    name: "Spring Launch",
    brandId: BRAND,
    brand: { brandName: "Acme", name: "Acme" },
  };
}

function earnCampaign() {
  return {
    id: "camp-1",
    userId: "creator-a",
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "ADD",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    connectedAccounts: [{ id: "acc-1" }],
  };
}

function earnPost() {
  return {
    viewCount: 1000,
    connectedAccountId: "acc-1",
    postedAt: new Date("2026-02-04T00:00:00Z"),
    excludeFromEarnings: false,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: null,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: null,
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: null,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: null,
    cpmMinViewsSnapshot: null,
    manualEarningsOverride: null,
    unifiedVideoLink: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue({
    userId: BRAND,
    brandId: BRAND,
    teamRole: "OWNER",
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
  ]);
  mockPrisma.payCycle.findFirst.mockResolvedValue({
    id: "cycle-1",
    periodStart: CYCLE_START,
    periodEnd: CYCLE_END,
  });
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice", image: null },
  ]);
  mockPrisma.campaign.findMany.mockImplementation((args) =>
    args.select?.connectedAccounts ? [earnCampaign()] : [memberCampaign()],
  );
  mockPrisma.platformPost.findMany.mockImplementation((args) => {
    if (args.where?.connectedAccountId) return [earnPost()];
    if (args.where?.connectedAccount) return [viewPost("creator-a", 250)];
    return [];
  });
  mockPrisma.connectedAccount.findMany.mockResolvedValue([
    {
      id: "acc-1",
      userId: "creator-a",
      platform: "INSTAGRAM",
      username: "alice",
      platformUserId: null,
    },
  ]);
});

describe("GET /api/brand/dashboard-leaderboard", () => {
  it("resolves cycle bounds from this brand's PayCycle and scopes stats/earnings to the brand", async () => {
    const res = await GET(req("?range=cycle&cycleId=cycle-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mockPrisma.payCycle.findFirst).toHaveBeenCalledWith({
      where: { id: "cycle-1", brandId: BRAND },
      select: { id: true, periodStart: true, periodEnd: true },
    });
    expect(body[0]).toMatchObject({
      rank: 1,
      creatorId: "creator-a",
      totalViews: 250,
      videoCount: 1,
      totalEarnings: 25,
    });

    const viewWhere = mockPrisma.platformPost.findMany.mock.calls.find(
      ([args]) => args.where?.connectedAccount,
    )?.[0].where;
    expect(viewWhere.connectedAccount.campaign).toEqual({ brandId: BRAND });
    expect(viewWhere.postedAt).toEqual({
      gte: CYCLE_START,
      lte: CYCLE_END,
    });

    const earningsWhere = mockPrisma.platformPost.findMany.mock.calls.find(
      ([args]) => args.where?.connectedAccountId,
    )?.[0].where;
    expect(earningsWhere.postedAt).toEqual(viewWhere.postedAt);
    expect(earningsWhere.mediaType).toEqual({
      in: ["VIDEO", "REELS", "REEL"],
    });
  });

  it("rejects a missing cycle id before reading members", async () => {
    const res = await GET(req("?range=cycle"));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});
