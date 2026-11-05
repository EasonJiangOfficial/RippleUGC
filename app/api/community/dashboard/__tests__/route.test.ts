/**
 * Integration tests for GET /api/community/dashboard.
 *
 * The route guards with `requireCommunityLeader()` and aggregates each member's
 * activity across ALL of their campaigns/brands via the real `./aggregate`
 * helpers (only prisma + the leader guard + image resolver are mocked). These
 * tests assert:
 *   - 403 propagates when the caller is NOT a community leader.
 *   - Aggregation groups by member `userId` across MULTIPLE campaigns/brands
 *     (the BUG A regression guard), NOT a single campaignId — the scheduledPost
 *     query carries no campaignId filter.
 *   - Earnings METRICS are layered on (leader-only) for each member.
 *   - Empty community → 200 with a zeroed shape.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Mock Prisma (the real aggregate helpers read through this) ───────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn(), findFirst: vi.fn() },
  payment: { groupBy: vi.fn() },
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  postTarget: { findMany: vi.fn() },
  // @handle decoration for the TOP leaderboard rows (attachLeaderboardAccounts).
  connectedAccount: { findMany: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Image resolver: identity passthrough ────────────────────────────────────
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/dashboard/route";

function req(window?: string): NextRequest {
  const qs = window ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/community/dashboard${qs}`);
}

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function stubLeader() {
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Safe empty defaults; individual tests override.
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findFirst.mockResolvedValue(null);
  mockPrisma.payment.groupBy.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/community/dashboard · auth", () => {
  it("propagates the guard's 403 when caller is not a community leader", async () => {
    const forbidden = new Response(JSON.stringify({ error: "x" }), {
      status: 403,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: forbidden,
    });

    const res = await GET(req());
    expect(res).toBe(forbidden);
    expect(res.status).toBe(403);
    // Guard short-circuits before any DB read.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/dashboard · empty community", () => {
  it("returns a zeroed shape (200) when the community has no members", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.communityName).toBe("Creator Catalyst");
    expect(body.totalMembers).toBe(0);
    expect(body.totalVideos).toBe(0);
    expect(body.totalViews).toBe(0);
    expect(body.members).toEqual([]);
    expect(body.leaderboard).toEqual([]);
    // Never aggregate posts for an empty community.
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/dashboard · cross-campaign aggregation (BUG A)", () => {
  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a", joinedAt: new Date() },
      { creatorId: "creator-b", joinedAt: new Date() },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
      { id: "creator-b", name: "Bob", image: null },
    ]);
  });

  it("groups views/videos by member userId across MULTIPLE campaigns, not one campaignId", async () => {
    // creator-a has two PlatformPost videos across their connected accounts
    // (all-posts, not just Ripple), creator-b one. Brand attribution comes from
    // the member's campaigns. This is the BUG A (group-by-userId) regression guard.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // creator-a: 2 standalone videos on account acc-a (1000 + 2500 = 3500 views).
      {
        id: "pp-a1",
        viewCount: 1000,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        id: "pp-a2",
        viewCount: 2500,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        id: "pp-b1",
        viewCount: 100,
        connectedAccountId: "acc-b",
        connectedAccount: { userId: "creator-b" },
        unifiedVideoLink: null,
      },
    ]);
    // Campaigns: read by aggregateMembers (brands) AND aggregateMemberEarnings
    // (current rate × accounts). creator-a's paying campaign pays $150/video on
    // acc-a → 2 videos = $300; creator-b's campaign pays $0.
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        paymentPerVideo: 150,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-a" }],
      },
      {
        userId: "creator-a",
        name: "Holiday Push",
        brandId: "brand-y",
        brand: { brandName: "BrandY", name: null },
        paymentPerVideo: null,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [],
      },
      {
        userId: "creator-b",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        paymentPerVideo: 0,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-b" }],
      },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalMembers).toBe(2);
    // 2 posts for A + 1 for B
    expect(body.totalVideos).toBe(3);
    // 1500 + 2000 + 100
    expect(body.totalViews).toBe(3600);

    const byId = Object.fromEntries(
      body.members.map((m: { creatorId: string }) => [m.creatorId, m]),
    );
    expect(byId["creator-a"].totalViews).toBe(3500);
    expect(byId["creator-a"].videoCount).toBe(2);
    // Distinct brands across the member's campaigns.
    expect(byId["creator-a"].brands.sort()).toEqual(["BrandX", "BrandY"]);
    expect(byId["creator-a"].brandCount).toBe(2);
    // Distinct campaign names the member is placed into (FIX 2).
    expect(byId["creator-a"].campaigns.sort()).toEqual([
      "Holiday Push",
      "Summer Drop",
    ]);
    expect(byId["creator-a"].campaignCount).toBe(2);
    // Leader-only earnings metric.
    expect(byId["creator-a"].totalEarnings).toBe(300);
    expect(byId["creator-b"].totalEarnings).toBe(0);

    // COMMUNITY: the `campaigns` bundle (visuals 9–12) is OMITTED entirely —
    // owner 2026-07-17 dropped the per-campaign-name lens from the community
    // dashboard ("there are multiple campaigns that a creator in the
    // community is linked to. Not just one campaign"), and `buildOrgDashboard`
    // now skips the underlying `aggregateCampaigns` Prisma aggregation for
    // community rather than compute a payload the client discards. The brand
    // campaign-name resolver is NEVER invoked on the community path either.
    expect(body.campaigns).toBeUndefined();
    expect(mockPrisma.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("never pins a single campaignId (groups by userId across ALL campaigns)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    await GET(req());

    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalled();
    for (const call of mockPrisma.scheduledPost.findMany.mock.calls) {
      const where = call[0].where;
      // BUG A guard: every scheduledPost query groups by member userId across
      // ALL their campaigns and is scoped to PUBLISHED. It must NEVER pin a
      // concrete campaignId value — that would re-introduce the single-campaign
      // BUG A. The campaign-attribution lane's `campaignId: { not: null }`
      // ("any attributed campaign") is allowed; a string campaignId is not.
      expect(where.userId.in).toEqual(["creator-a", "creator-b"]);
      expect(where.status).toBe("PUBLISHED");
      expect(typeof where.campaignId).not.toBe("string");
    }
  });

  it("coalesces null viewCount to 0 (BUG B — viewCounts are all 0 today)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: null,
        paymentPerVideoSnapshot: 0,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "MAX",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
    ]);
    const res = await GET(req());
    const body = await res.json();
    const a = body.members.find(
      (m: { creatorId: string }) => m.creatorId === "creator-a",
    );
    expect(a.totalViews).toBe(0);
    expect(a.videoCount).toBe(1);
    expect(Number.isNaN(a.totalViews)).toBe(false);
  });

  it("ranks the leaderboard by total views desc", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 50,
        paymentPerVideoSnapshot: 0,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "MAX",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        viewCount: 9000,
        paymentPerVideoSnapshot: 0,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "MAX",
        connectedAccount: { userId: "creator-b" },
        unifiedVideoLink: null,
      },
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(body.leaderboard[0]).toMatchObject({
      rank: 1,
      creatorId: "creator-b",
      totalViews: 9000,
    });
    expect(body.leaderboard[1]).toMatchObject({
      rank: 2,
      creatorId: "creator-a",
      totalViews: 50,
    });
    // LEADER payload: entries carry the read-only earnings metric (owner:
    // the coach dashboard shows how much each student made). The route is
    // requireCommunityLeader-guarded, so this never reaches a member; the
    // member-facing money-free pin lives on the windowed leaderboard route
    // test + the rankLeaderboard unit tests.
    expect(body.leaderboard[0]).toHaveProperty("totalEarnings");
  });
});
