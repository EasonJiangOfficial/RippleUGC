/**
 * Integration tests for GET /api/brand/creator-shares — the all-time
 * per-creator rollup endpoint behind the brand dashboard's creator-share
 * donut band.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not an authenticated brand; a
 *    COMMUNITY org is rejected with 403 before any aggregation.
 *  - Empty brand → 200 zeroed payload (no PlatformPost query).
 *  - Every PlatformPost read is brand-scoped (`connectedAccount.campaign.
 *    brandId === brand.brandId`) — the #244 cross-brand leak guard.
 *  - The payload carries per-creator rollups + per-platform post counts
 *    INCLUDING Facebook.
 *
 * Only prisma + the brand guard are mocked; the real aggregateCreatorShares
 * rollup runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  platformPost: { findMany: vi.fn() },
  payCycle: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/brand/creator-shares/route";

const BRAND = "brand-1";
const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/creator-shares${qs}`);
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
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice" },
    { id: "creator-b", name: "Bob" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.payCycle.findFirst.mockResolvedValue(null);
});

describe("GET /api/brand/creator-shares · auth", () => {
  it("propagates the guard's 401 and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET();
    expect(res).toBe(unauthorized);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 before any aggregation", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/community/i);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/creator-shares · empty brand", () => {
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

describe("GET /api/brand/creator-shares · brand scope (#244)", () => {
  it("pins the PlatformPost read to this brand's campaign accounts", async () => {
    await GET();
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
  });

  it("applies a brand-owned pay-cycle window to the PlatformPost read", async () => {
    const periodStart = new Date("2026-02-01T00:00:00Z");
    const periodEnd = new Date("2026-02-14T23:59:59.999Z");
    mockPrisma.payCycle.findFirst.mockResolvedValue({
      id: "cycle-1",
      periodStart,
      periodEnd,
    });
    const res = await GET(req("?range=cycle&cycleId=cycle-1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.payCycle.findFirst).toHaveBeenCalledWith({
      where: { id: "cycle-1", brandId: BRAND },
      select: { id: true, periodStart: true, periodEnd: true },
    });
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({ gte: periodStart, lte: periodEnd });
  });
});

describe("GET /api/brand/creator-shares · payload", () => {
  it("returns rolled-up creators + per-platform post counts incl. Facebook", async () => {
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
    expect(body.creators).toEqual([
      {
        creatorId: "creator-a",
        name: "Alice",
        videos: 1,
        totalViews: 300, // de-duped: best copy of the cross-post
        engagement: 0,
        viewsByPlatform: {
          INSTAGRAM: 100,
          TIKTOK: 300,
          YOUTUBE: 0,
          FACEBOOK: 0,
        },
      },
      {
        creatorId: "creator-b",
        name: "Bob",
        videos: 1,
        totalViews: 40,
        engagement: 10,
        viewsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 40 },
      },
    ]);
    expect(body.postsByPlatform).toEqual({
      INSTAGRAM: 1,
      TIKTOK: 1,
      YOUTUBE: 0,
      FACEBOOK: 1,
    });
  });
});
