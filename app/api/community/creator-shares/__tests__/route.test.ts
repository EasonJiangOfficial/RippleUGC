/**
 * Integration tests for GET /api/community/creator-shares — the community
 * port of the brand creator-share donut endpoint.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not a community leader; no DB read.
 *  - Empty community → 200 zeroed payload (no PlatformPost query).
 *  - COMMUNITY scope: the PlatformPost read covers member accounts across ALL
 *    their campaigns — NO `campaign.brandId` pin (the "layer above brands"
 *    model; the brand route pins, this one must not).
 *  - The payload rolls up creators + per-platform post counts and is
 *    MONEY-FREE — no pay/earnings/payout key anywhere in the JSON.
 *
 * Only prisma + the leader guard are mocked; the real aggregateCreatorShares
 * rollup runs through the mocked prisma.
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
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/community/creator-shares/route";

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/community/creator-shares${qs}`);
}

let fixtureId = 0;
function makePost(p: {
  userId: string;
  platform?: string;
  views?: number;
  likes?: number;
  comments?: number;
  uv?: string | null;
}) {
  return {
    id: `row-${++fixtureId}`, platformPostId: `post-${fixtureId}`,
    permalinkUrl: null, connectedAccountId: `account-${p.userId}`, postedAt: null,
    shareCount: null, savedCount: null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    platform: p.platform ?? "INSTAGRAM",
    viewCount: p.views ?? 0,
    likeCount: p.likes ?? 0,
    commentCount: p.comments ?? 0,
    connectedAccount: { userId: p.userId },
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice" },
    { id: "creator-b", name: "Bob" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/community/creator-shares · auth", () => {
  it("propagates the guard's error and never touches the DB", async () => {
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
    const res = await GET();
    expect(res).toBe(forbidden);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creator-shares · empty community", () => {
  it("returns the zeroed payload (200) and never queries posts", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      creators: [],
      postsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    });
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creator-shares · community scope", () => {
  it("reads member accounts across ALL campaigns — no brand pin", async () => {
    await GET();
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    // The brand route pins `campaign: { brandId }`; the community lens MUST NOT.
    expect(where.connectedAccount.campaign).toBeUndefined();
  });

  it("applies the overview custom window to the PlatformPost read", async () => {
    const res = await GET(req("?range=custom&start=2026-01-01&end=2026-01-31"));
    expect(res.status).toBe(200);
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({
      gte: new Date("2026-01-01T00:00:00.000Z"),
      lte: new Date("2026-01-31T23:59:59.999Z"),
    });
  });
});

describe("GET /api/community/creator-shares · payload (money-free)", () => {
  it("returns rolled-up creators + per-platform post counts, with NO pay fields", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ userId: "creator-a", platform: "INSTAGRAM", views: 100, uv: "uv1" }),
      makePost({ userId: "creator-a", platform: "TIKTOK", views: 300, uv: "uv1" }),
      makePost({
        userId: "creator-b",
        platform: "FACEBOOK",
        views: 40,
        likes: 7,
        comments: 3,
      }),
    ]);
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creators).toHaveLength(2);
    expect(body.creators[0]).toMatchObject({
      creatorId: "creator-a",
      name: "Alice",
      videos: 1,
      totalViews: 300, // de-duped: best copy of the cross-post
    });
    expect(body.postsByPlatform).toEqual({
      INSTAGRAM: 1,
      TIKTOK: 1,
      YOUTUBE: 0,
      FACEBOOK: 1,
    });
    // HARD RULE: the community lens is money-free — no pay key may appear.
    expect(JSON.stringify(body)).not.toMatch(
      /earnings|payout|paid|pending|amount|budget|cpm/i,
    );
  });
});
