/**
 * Integration tests for GET /api/community/creators/[id].
 *
 * The community LEADER creator-detail metrics route. Validates:
 *  - LEADER gating (the guard error propagates; no further queries run).
 *  - MEMBER scoping: a creator who is NOT in this leader's community roster →
 *    404 (IDOR guard) — never let a leader view a non-member.
 *  - MONEY-FREE response shape: no earnings / payment / payout fields anywhere
 *    (and no email PII leak).
 *  - Happy path: cross-brand (no campaignId pin) views/videos, per-platform
 *    views exhaustive over the enum, top videos sorted by views, joinedAt.
 *
 * Only prisma + the leader guard + the image resolver are mocked; the real
 * `../../dashboard/aggregate` helpers run so the aggregation contract is
 * exercised (mirrors app/api/community/creators/__tests__).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Mock Prisma ─────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn(), findUnique: vi.fn() },
  user: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/creators/[id]/route";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/community/creators/creator-a");
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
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

/**
 * A PlatformPost row carrying the union of fields BOTH lanes select: the
 * route's content lane (id/platform/viewCount/mediaUrl/postedAt) AND the shared
 * `aggregateMemberViewStats` lane (the nested `connectedAccount.userId`). Prisma
 * `select` would return only the asked-for fields per call; the mock returns the
 * superset and each lane ignores the extras. `userId` defaults to "creator-a".
 */
function pp(
  id: string,
  platform: string,
  viewCount: number,
  opts: {
    uvId?: string | null;
    postedAt?: Date | null;
    userId?: string;
    username?: string | null;
    platformPostId?: string;
    permalinkUrl?: string | null;
  } = {},
) {
  return {
    id,
    platformPostId: opts.platformPostId ?? id,
    platform,
    viewCount,
    mediaUrl: `https://cdn/${id}.jpg`,
    permalinkUrl: opts.permalinkUrl ?? null,
    postedAt: opts.postedAt ?? new Date(),
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
    connectedAccount: {
      userId: opts.userId ?? "creator-a",
      username: opts.username ?? "alice",
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("GET /api/community/creators/[id] · auth", () => {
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

    const res = await GET(req(), params("creator-a"));
    expect(res).toBe(forbidden);
    // No data queries run once the guard fails.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators/[id] · member scoping (IDOR)", () => {
  it("returns 404 when the creator is NOT a member of this community", async () => {
    stubLeader();
    // Roster has only creator-a; ask for creator-z.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);

    const res = await GET(req(), params("creator-z"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/not a member/i);
    // We bail BEFORE running any per-member metric query.
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 for an empty community (no roster)", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req(), params("creator-a"));
    expect(res.status).toBe(404);
  });

  it("checks membership against THIS leader's communityId", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
    ]);

    await GET(req(), params("creator-a"));
    // getCommunityMemberIds keys on the leader's communityId (the org id).
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "community-1" } }),
    );
  });
});

describe("GET /api/community/creators/[id] · happy path (money-free)", () => {
  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({
      joinedAt: new Date("2024-03-01T00:00:00.000Z"),
    });
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: "https://img/a.jpg" },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        connectedAccounts: [{ id: "acc-a" }],
      },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "acc-a", platform: "INSTAGRAM", username: "alice", platformUserId: null },
      { id: "acc-b", platform: "TIKTOK", username: "alicetok", platformUserId: null },
    ]);
  });

  it("returns money-free cross-brand metrics for a member", async () => {
    // Two IG posts + one TikTok post, all in the 90-day window. The aggregate
    // view-stats lane AND the route's content lane both read platformPost; the
    // mock returns the same superset for both calls.
    mockPrisma.platformPost.findMany.mockImplementation((arg: { where?: { connectedAccount?: { userId?: unknown } } }) => {
      // aggregateMemberViewStats + the route's content query both filter on
      // connectedAccount.userId — return the post set for those.
      if (arg?.where?.connectedAccount?.userId) {
        return Promise.resolve([
          pp("p1", "INSTAGRAM", 1000),
          pp("p2", "INSTAGRAM", 500),
          pp("p3", "TIKTOK", 250),
        ]);
      }
      // buildProfileUrlMap's TikTok permalink lookup (connectedAccountId) →
      // none needed for this assertion set.
      return Promise.resolve([]);
    });

    const res = await GET(req(), params("creator-a"));
    expect(res.status).toBe(200);
    const body = await res.json();

    // Identity (name + handle + joinedAt), NO email.
    expect(body.creator.id).toBe("creator-a");
    expect(body.creator.name).toBe("Alice");
    expect(body.creator.username).toBe("alice");
    expect(body.creator.joinedAt).toBe("2024-03-01T00:00:00.000Z");
    expect(body.creator.email).toBeUndefined();

    // Metrics: total reach across ALL accounts; 3 standalone videos.
    expect(body.creator.totalViews).toBe(1750);
    expect(body.creator.videoCount).toBe(3);
    expect(body.creator.platforms.sort()).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(body.creator.connectedAccountCount).toBe(2);

    // Cross-brand context (money-free).
    expect(body.creator.brands).toEqual(["BrandX"]);
    expect(body.creator.brandCount).toBe(1);
    expect(body.creator.campaigns).toEqual(["Summer Drop"]);

    // Per-platform views exhaustive over the enum.
    expect(body.viewsPerPlatform.instagram).toBe(1500);
    expect(body.viewsPerPlatform.tiktok).toBe(250);
    expect(body.viewsPerPlatform.youtube).toBe(0);
    expect(body.viewsPerPlatform.facebook).toBe(0);

    // Top videos sorted by views desc.
    expect(body.topVideos.map((v: { postId: string }) => v.postId)).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    expect(body.topVideos[0].views).toBe(1000);
    expect(body.topVideos[0]).toMatchObject({
      platformPostId: "p1",
      permalinkUrl: null,
      username: "alice",
    });
  });

  it("never returns money/earnings/payment/payout fields (MONEY-FREE)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("p1", "INSTAGRAM", 1000),
    ]);

    const res = await GET(req(), params("creator-a"));
    const body = await res.json();
    const serialized = JSON.stringify(body).toLowerCase();

    for (const banned of [
      "earning",
      "payment",
      "payout",
      "totalpaid",
      "amount",
      "cpm",
      "bonus",
      "\"email\"",
    ]) {
      expect(serialized).not.toContain(banned);
    }
    // No earnings array (the brand route has earningsPerMonth — this must not).
    expect(body.earningsPerMonth).toBeUndefined();
  });

  it("scopes the per-member content query to this member's LIVE accounts, across every campaign AND none", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req(), params("creator-a"));

    // COMMUNITY lens (the layer above brands): every live account of the
    // member, with NO campaign predicate at all. An account with no campaign
    // is a normal live connect, not an orphan — filtering campaignId IS NULL
    // here is what blanked five real members' pages (#1155 → this fix).
    const contentCall = mockPrisma.platformPost.findMany.mock.calls.find(
      (c) => c[0]?.where?.connectedAccount?.userId === "creator-a",
    );
    expect(contentCall).toBeTruthy();
    expect(contentCall![0].where.connectedAccount).toEqual({
      userId: "creator-a",
      disconnectedAt: null,
    });
  });

  it("reads live connected accounts with no campaign predicate, and never tokens", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req(), params("creator-a"));
    const where = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ userId: "creator-a", disconnectedAt: null });
    // Lean select — never tokens/secrets.
    const select = mockPrisma.connectedAccount.findMany.mock.calls[0][0].select;
    expect(select.accessToken).toBeUndefined();
    expect(select.refreshToken).toBeUndefined();
  });
});
