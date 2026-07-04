/**
 * Integration tests for GET /api/community/latest-posts — the community port
 * of the brand Latest-Posts feed endpoint.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not a community leader; no DB read.
 *  - Empty community → 200 `{posts: [], nextOffset: null, total: 0}` with no
 *    PlatformPost query.
 *  - Pagination params clamp like the brand route (missing limit → default
 *    10, capped at the max batch size; bad offsets → 0).
 *  - COMMUNITY scope on BOTH the count and the page read: member accounts
 *    across ALL their campaigns — NO `campaign.brandId` pin.
 *  - Rows serialize newest-first with proxied thumbnails, and the payload is
 *    MONEY-FREE.
 *
 * Only prisma + the leader guard + the thumbnail proxy are mocked; the real
 * aggregateLatestPosts runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn(), count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import { GET } from "@/app/api/community/latest-posts/route";

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/community/latest-posts${qs}`);
}

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function makeRow(id: string, views = 10) {
  return {
    id: `row-${id}`,
    platformPostId: id,
    platform: "INSTAGRAM",
    mediaUrl: `https://cdn/${id}.jpg`,
    caption: `caption ${id}`,
    viewCount: views,
    likeCount: 2,
    postedAt: new Date("2026-06-01T00:00:00Z"),
    connectedAccount: { username: "alex" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.platformPost.count.mockResolvedValue(0);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/community/latest-posts · auth", () => {
  it("propagates the guard's error and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET(req());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/latest-posts · empty community", () => {
  it("returns the empty page (200) and never queries posts", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ posts: [], nextOffset: null, total: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.count).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/latest-posts · pagination clamps", () => {
  it("defaults to the 10-row first page when limit is missing", async () => {
    await GET(req());
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.skip).toBe(0);
    expect(args.take).toBe(10);
  });

  it("caps an oversized limit at the max batch size (48)", async () => {
    await GET(req("?limit=9999"));
    const args = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(args.take).toBe(48);
  });

  it("coerces a negative/garbage offset to 0", async () => {
    await GET(req("?offset=-5"));
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].skip).toBe(0);
  });
});

describe("GET /api/community/latest-posts · community scope", () => {
  it("reads member accounts across ALL campaigns on count + page — no brand pin", async () => {
    await GET(req());
    for (const where of [
      mockPrisma.platformPost.count.mock.calls[0][0].where,
      mockPrisma.platformPost.findMany.mock.calls[0][0].where,
    ]) {
      expect(where.connectedAccount.userId.in).toEqual([
        "creator-a",
        "creator-b",
      ]);
      expect(where.connectedAccount.disconnectedAt).toBeNull();
      // The brand route pins `campaign: { brandId }`; the community lens must not.
      expect(where.connectedAccount.campaign).toBeUndefined();
    }
  });
});

describe("GET /api/community/latest-posts · payload (money-free)", () => {
  it("serializes rows with proxied thumbnails, a working cursor and NO pay fields", async () => {
    mockPrisma.platformPost.count.mockResolvedValue(12);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makeRow("p1", 100),
      makeRow("p2", 50),
    ]);
    const res = await GET(req("?limit=2"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.total).toBe(12);
    expect(body.nextOffset).toBe(2);
    expect(body.posts[0]).toMatchObject({
      platformPostId: "p1",
      platform: "INSTAGRAM",
      username: "alex",
      thumbnailUrl: "heal:PLATFORM_POST:row-p1",
      views: 100,
      likes: 2,
    });
    // HARD RULE: the community lens is money-free.
    expect(JSON.stringify(body)).not.toMatch(
      /earnings|payout|paid|pending|budget|cpm/i,
    );
  });
});
