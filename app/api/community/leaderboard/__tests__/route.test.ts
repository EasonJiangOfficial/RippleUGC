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
  platformPost: { findMany: vi.fn() },
  // @handle decoration for the TOP leaderboard rows (attachLeaderboardAccounts).
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/leaderboard/route";

/** A PlatformPost row as the all-posts view/video source selects it (id keys groupSameVideo). */
let ppSeq = 0;
function pp(userId: string, views: number, uvId?: string) {
  const id = `pp-${++ppSeq}`;
  return {
    id,
    platform: "TIKTOK",
    platformPostId: id,
    viewCount: views,
    connectedAccount: { userId },
    unifiedVideoLink: uvId ? { unifiedVideoId: uvId } : null,
  };
}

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
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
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

  it("applies NO postedAt filter on the all-posts query for window=all", async () => {
    await GET(req("all"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toBeUndefined();
    expect(where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
  });

  it("applies a postedAt lower-bound on the all-posts query for a 7d window", async () => {
    await GET(req("7d"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte).toBeInstanceOf(Date);
  });

  it("uses an EARLIER lower-bound for 30d than for 7d", async () => {
    await GET(req("7d"));
    const sevenStart: Date =
      mockPrisma.platformPost.findMany.mock.calls[0][0].where.postedAt.gte;

    vi.clearAllMocks();
    seedTwoMembers();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req("30d"));
    const thirtyStart: Date =
      mockPrisma.platformPost.findMany.mock.calls[0][0].where.postedAt.gte;

    expect(thirtyStart.getTime()).toBeLessThan(sevenStart.getTime());
  });
});

describe("GET /api/community/leaderboard · ranking", () => {
  beforeEach(() => {
    stubLeader();
    seedTwoMembers();
  });

  it("ranks members by total views descending and is money-free", async () => {
    // creator-b cross-posted one video (best copy 5000, never 5000 + 5; ONE
    // video); creator-a one 10-view video.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("creator-a", 10),
      pp("creator-b", 5000, "uv-b"),
      pp("creator-b", 5, "uv-b"),
    ]);

    const res = await GET(req("all"));
    const body = await res.json();

    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      rank: 1,
      creatorId: "creator-b",
      totalViews: 5000,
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

  it("attaches @handles to top rows COMMUNITY-scoped (no brand pin, no emails)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("creator-a", 10),
      pp("creator-b", 5000, "uv-b"),
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      {
        id: "ig-b",
        userId: "creator-b",
        platform: "INSTAGRAM",
        username: "bob.ig",
        platformUserId: null,
      },
      {
        id: "tt-b",
        userId: "creator-b",
        platform: "TIKTOK",
        username: "bob.tt",
        platformUserId: null,
      },
    ]);

    const res = await GET(req("all"));
    const body = await res.json();

    // Handle lookup: currently-connected accounts only, NEVER pinned to a
    // campaign/brand (the community lens spans ALL a member's campaigns), and
    // never selecting emails.
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where.userId.in).toEqual(["creator-b", "creator-a"]);
    expect(args.where.disconnectedAt).toBeNull();
    expect(args.where).not.toHaveProperty("campaign");
    expect(args.select).toEqual({
      id: true,
      userId: true,
      platform: true,
      username: true,
      platformUserId: true,
    });

    expect(body[0].accounts).toMatchObject([
      { platform: "INSTAGRAM", username: "bob.ig" },
      { platform: "TIKTOK", username: "bob.tt" },
    ]);
    expect(body[1].accounts).toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/email/i);
  });

  it("decorates EVERY ranked row with handles — no top-10 depth cap (rows view)", async () => {
    // 12 members — past the old LEADERBOARD_ACCOUNTS_LIMIT of 10.
    const ids = Array.from({ length: 12 }, (_, i) => `creator-${i + 1}`);
    mockPrisma.brandMembership.findMany.mockResolvedValue(
      ids.map((creatorId) => ({ creatorId })),
    );
    mockPrisma.user.findMany.mockResolvedValue(
      ids.map((id) => ({ id, name: id, image: null })),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(
      ids.map((id, i) => pp(id, (12 - i) * 100)),
    );

    const res = await GET(req("all"));
    const body = await res.json();

    expect(body).toHaveLength(12);
    // The handle lookup spans the FULL roster …
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where.userId.in).toHaveLength(12);
    // … and even the deepest row carries the accounts key (empty here).
    expect(body[10].accounts).toEqual([]);
    expect(body[11].accounts).toEqual([]);
  });
});
