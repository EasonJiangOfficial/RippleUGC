/**
 * Route tests for GET /api/community/dashboard-leaderboard — the dashboard-only
 * windowed leaderboard that includes leader-facing earnings.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/community/dashboard-leaderboard/route";

function req(qs = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/community/dashboard-leaderboard${qs}`,
  );
}

function viewPost(userId: string, views: number) {
  return {
    viewCount: views,
    connectedAccount: { userId },
    unifiedVideoLink: null,
  };
}

function earnCampaign() {
  return {
    id: "camp-1",
    userId: "creator-a",
    paymentPerVideo: 10,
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
    viewCount: 500,
    connectedAccountId: "acc-1",
    postedAt: new Date("2026-01-05T00:00:00Z"),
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
  mockRequireCommunityLeader.mockResolvedValue({
    userId: "leader-1",
    communityId: "community-1",
    communityName: "Creator Catalyst",
    teamRole: "OWNER",
    error: null,
  });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice", image: null },
  ]);
  mockPrisma.campaign.findMany.mockImplementation((args) =>
    args.select?.connectedAccounts ? [earnCampaign()] : [],
  );
  mockPrisma.platformPost.findMany.mockImplementation((args) => {
    if (args.where?.connectedAccountId) return [earnPost()];
    if (args.where?.connectedAccount) return [viewPost("creator-a", 120)];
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

describe("GET /api/community/dashboard-leaderboard", () => {
  it("returns a windowed, earnings-bearing leaderboard without touching the money-free route", async () => {
    const res = await GET(
      req("?range=custom&start=2026-01-01&end=2026-01-31"),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body[0]).toMatchObject({
      rank: 1,
      creatorId: "creator-a",
      totalViews: 120,
      videoCount: 1,
      totalEarnings: 10,
    });

    const viewWhere = mockPrisma.platformPost.findMany.mock.calls.find(
      ([args]) => args.where?.connectedAccount,
    )?.[0].where;
    expect(viewWhere.postedAt).toEqual({
      gte: new Date("2026-01-01T00:00:00.000Z"),
      lte: new Date("2026-01-31T23:59:59.999Z"),
    });

    const earningsWhere = mockPrisma.platformPost.findMany.mock.calls.find(
      ([args]) => args.where?.connectedAccountId,
    )?.[0].where;
    expect(earningsWhere.postedAt).toEqual(viewWhere.postedAt);
    expect(earningsWhere.mediaType).toEqual({
      in: ["VIDEO", "REELS", "REEL"],
    });
  });

  it("rejects incomplete custom windows before aggregation", async () => {
    const res = await GET(req("?range=custom&start=2026-01-01"));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});
