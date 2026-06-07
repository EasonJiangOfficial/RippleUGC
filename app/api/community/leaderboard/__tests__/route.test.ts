/**
 * Integration tests for GET /api/community/leaderboard?window=7d|30d|all.
 *
 * Members ranked by total video views, aggregated across ALL their campaigns
 * (cross-campaign — no `campaignId` param, contrast with the brand leaderboard).
 * Guarded by `requireCommunityLeader()`. An invalid `window` value is a 400.
 *
 * Asserts:
 *   - 403 propagates when caller isn't a community leader.
 *   - Bad `?window=` → 400 (zod enum at the boundary).
 *   - Window selection drives the PostTarget time filter (7d/30d apply a
 *     `publishedAt >= start` bound; `all` applies none).
 *   - Ranking is by total views desc; the payload is money-free.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/leaderboard/route";

function req(window?: string): NextRequest {
  const qs = window !== undefined ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/community/leaderboard${qs}`);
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

function seedTwoMembers() {
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice", image: null },
    { id: "creator-b", name: "Bob", image: null },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
});

describe("GET /api/community/leaderboard · auth", () => {
  it("propagates the guard error when caller is not a community leader (403)", async () => {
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
    const res = await GET(req("all"));
    expect(res).toBe(forbidden);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/leaderboard · window validation", () => {
  beforeEach(() => stubLeader());

  it("returns 400 for an unknown window value", async () => {
    const res = await GET(req("garbage"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/window/i);
    // Bad input is rejected before any aggregation.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("defaults to 'all' when window is omitted", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
  });

  it.each(["7d", "30d", "all"])("accepts window=%s", async (w) => {
    const res = await GET(req(w));
    expect(res.status).toBe(200);
  });
});

describe("GET /api/community/leaderboard · empty community", () => {
  it("returns an empty array (200) when there are no members", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req("all"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/leaderboard · window filtering", () => {
  beforeEach(() => {
    stubLeader();
    seedTwoMembers();
  });

  it("applies NO time filter on PostTarget for window=all", async () => {
    await GET(req("all"));
    const call = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    // All-time still counts only published platform targets.
    expect(call.select.targets.where).toEqual({ status: "PUBLISHED" });
  });

  it("applies a publishedAt lower-bound on PostTarget for a 7d window", async () => {
    await GET(req("7d"));
    const call = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    const targetWhere = call.select.targets.where;
    expect(targetWhere).toBeDefined();
    expect(targetWhere.status).toBe("PUBLISHED");
    expect(targetWhere.publishedAt.gte).toBeInstanceOf(Date);
    expect(targetWhere.publishedAt.not).toBeNull();
  });

  it("uses an EARLIER lower-bound for 30d than for 7d", async () => {
    await GET(req("7d"));
    const sevenStart: Date =
      mockPrisma.scheduledPost.findMany.mock.calls[0][0].select.targets.where
        .publishedAt.gte;

    vi.clearAllMocks();
    seedTwoMembers();
    await GET(req("30d"));
    const thirtyStart: Date =
      mockPrisma.scheduledPost.findMany.mock.calls[0][0].select.targets.where
        .publishedAt.gte;

    expect(thirtyStart.getTime()).toBeLessThan(sevenStart.getTime());
  });
});

describe("GET /api/community/leaderboard · ranking", () => {
  beforeEach(() => {
    stubLeader();
    seedTwoMembers();
  });

  it("ranks members by total views descending and is money-free", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      { userId: "creator-a", targets: [{ platformPost: { viewCount: 10 } }] },
      {
        userId: "creator-b",
        targets: [
          { platformPost: { viewCount: 5000 } },
          { platformPost: { viewCount: 5 } },
        ],
      },
    ]);

    const res = await GET(req("all"));
    const body = await res.json();

    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      rank: 1,
      creatorId: "creator-b",
      totalViews: 5005,
      videoCount: 1,
    });
    expect(body[1]).toMatchObject({
      rank: 2,
      creatorId: "creator-a",
      totalViews: 10,
    });
    // No earnings/money keys leak into the leaderboard payload.
    expect(body[0]).not.toHaveProperty("totalEarnings");
    expect(body[0]).not.toHaveProperty("brands");
  });
});
