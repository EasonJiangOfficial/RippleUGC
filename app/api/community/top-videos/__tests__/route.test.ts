/**
 * Integration tests for GET /api/community/top-videos — the community port of
 * the brand interactive Top-Videos endpoint.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not a community leader; no DB read.
 *  - Custom range validation: missing/invalid/inverted bounds → 400 before
 *    any aggregation.
 *  - COMMUNITY scope: the PlatformPost read covers member accounts across ALL
 *    their campaigns — NO `campaign.brandId` pin and NO markedIrrelevantAt
 *    filter (community keeps the reach; only the brand lens hides disowned
 *    videos).
 *  - De-dup + ranking + pagination run for real, and rows carry the member's
 *    email (leader-facing parity with the baked dashboard payload).
 *  - MONEY-FREE: no pay key anywhere in the JSON.
 *
 * Only prisma + the leader guard + the thumbnail proxy are mocked; the real
 * aggregateTopVideos runs through the mocked prisma.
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
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import { GET } from "@/app/api/community/top-videos/route";

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/community/top-videos${qs}`);
}

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function makePost(p: {
  id: string;
  userId: string;
  views: number;
  platform?: string;
  uv?: string | null;
  postedAt?: Date;
}) {
  return {
    platformPostId: p.id,
    platform: p.platform ?? "INSTAGRAM",
    mediaUrl: `https://cdn/${p.id}.jpg`,
    caption: p.id,
    viewCount: p.views,
    likeCount: 0,
    commentCount: 0,
    postedAt: p.postedAt ?? new Date("2026-06-01T00:00:00Z"),
    connectedAccount: { userId: p.userId },
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice", email: "alice@example.com" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/community/top-videos · auth", () => {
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
    const res = await GET(req());
    expect(res).toBe(forbidden);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/top-videos · custom range validation", () => {
  it.each([
    ["missing end", "?range=custom&start=2026-01-01"],
    ["missing start", "?range=custom&end=2026-01-31"],
    ["inverted", "?range=custom&start=2026-02-01&end=2026-01-01"],
  ])("rejects %s with 400 and no aggregation", async (_l, qs) => {
    const res = await GET(req(qs));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/top-videos · community scope", () => {
  it("reads member accounts across ALL campaigns — no brand pin, no irrelevant filter", async () => {
    await GET(req());
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["creator-a"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    // The brand route pins `campaign: { brandId }` and drops marked-irrelevant
    // posts; the community lens does neither.
    expect(where.connectedAccount.campaign).toBeUndefined();
    expect(where.markedIrrelevantAt).toBeUndefined();
  });
});

describe("GET /api/community/top-videos · ranking + pagination (money-free)", () => {
  it("de-dupes per UnifiedVideo, ranks by views and pages with nextOffset", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // One cross-posted video (uv1): the 300-view TikTok copy represents it.
      makePost({ id: "p1", userId: "creator-a", views: 100, uv: "uv1" }),
      makePost({
        id: "p2",
        userId: "creator-a",
        views: 300,
        platform: "TIKTOK",
        uv: "uv1",
      }),
      // Two standalone videos.
      makePost({ id: "p3", userId: "creator-a", views: 200 }),
      makePost({ id: "p4", userId: "creator-a", views: 50 }),
    ]);

    const res = await GET(req("?limit=2"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.total).toBe(3); // de-duped: uv1 + p3 + p4
    expect(body.videos.map((v: { platformPostId: string }) => v.platformPostId)).toEqual([
      "p2",
      "p3",
    ]);
    expect(body.nextOffset).toBe(2);
    // Leader-facing rows carry the member identity incl. email.
    expect(body.videos[0]).toMatchObject({
      creatorId: "creator-a",
      creatorName: "Alice",
      creatorEmail: "alice@example.com",
      views: 300,
    });
    // HARD RULE: the community lens is money-free.
    expect(JSON.stringify(body)).not.toMatch(
      /earnings|payout|paid|pending|budget|cpm/i,
    );
  });
});
