/**
 * Integration tests for GET /api/community/[communityId]/members-view — the
 * CREATOR-FACING (member) community leaderboard.
 *
 * These run the REAL aggregation (`@/lib/community/member-view/aggregate`) and
 * the shared `aggregateMemberViewStats` against a mocked Prisma, so the whole
 * stack is exercised end-to-end — not just type-checked. Only `requireSession`,
 * Prisma, and the image resolver are mocked.
 *
 * Coverage:
 *  - SECURITY: unauthenticated → 401; unknown / non-COMMUNITY org → 404;
 *    authenticated NON-MEMBER → 403; the guard reads membership from the SESSION
 *    userId (never a client value).
 *  - MONEY PRIVACY: the serialized response contains ZERO money-shaped keys, and
 *    no money-reading Prisma model is ever touched on this path.
 *  - LEADERBOARD: ranked by total views (desc); the viewer's row is flagged
 *    (`isViewer`) and `viewerRank` matches; headline totals reconcile.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock the SESSION guard (caller identity comes from here, never the client) ─
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── Mock Prisma. `payment` is present so we can ASSERT it is never read on the
//    member-facing path (any money leak would have to touch it). ──────────────
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  brandMembership: { findUnique: vi.fn(), findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  payment: { groupBy: vi.fn(), findMany: vi.fn(), aggregate: vi.fn() },
  campaign: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── resolveActingUserId: by default mirrors the session (acts as self). The
//    impersonation test overrides it to return the impersonated creator so a
//    leader "viewing as" sees the creator's member-view. ──────────────────────
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (sessionUserId?: string) =>
    mockResolveActingUserId(sessionUserId),
}));

// ── Image resolver: identity passthrough ────────────────────────────────────
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/[communityId]/members-view/route";
import { NextResponse } from "next/server";

// ─────────────────────────────── helpers ──────────────────────────────────

const COMMUNITY_ID = "community-1";
const VIEWER_ID = "viewer-creator";
const PEER_A = "peer-a";
const PEER_B = "peer-b";

function ctx(communityId = COMMUNITY_ID) {
  return { params: Promise.resolve({ communityId }) };
}

function call(communityId = COMMUNITY_ID) {
  return GET(new Request(`http://localhost/api/community/${communityId}/members-view`), ctx(communityId));
}

/** Money key fragments that must NEVER appear anywhere in the response. */
const MONEY_KEYS = [
  "earning",
  "earnings",
  "pay",
  "payment",
  "paymentpervideo",
  "payout",
  "payouts",
  "amount",
  "amountpaid",
  "revenue",
  "balance",
  "bonus",
  "viewbonus",
  "snapshot",
  "money",
  "price",
];

/** Recursively assert no money-shaped key exists anywhere in a JSON value. */
function assertNoMoneyKeys(value: unknown, path = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoMoneyKeys(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      for (const money of MONEY_KEYS) {
        expect(
          lower.includes(money),
          `money-shaped key "${key}" leaked at ${path}`,
        ).toBe(false);
      }
      assertNoMoneyKeys(v, `${path}.${key}`);
    }
  }
}

/** Seed a healthy community: viewer + 2 peers, all members of COMMUNITY_ID. */
function seedHealthyCommunity() {
  // Caller is authenticated.
  mockRequireSession.mockResolvedValue({
    session: { user: { id: VIEWER_ID } },
    userId: VIEWER_ID,
    error: null,
  });

  // Target is a real COMMUNITY org.
  mockPrisma.user.findUnique.mockResolvedValue({
    id: COMMUNITY_ID,
    orgType: "COMMUNITY",
    brandName: "The Pod",
    name: "The Pod",
  });

  // Viewer IS a member.
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-viewer" });

  // The community's members.
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: VIEWER_ID },
    { creatorId: PEER_A },
    { creatorId: PEER_B },
  ]);

  // Member identities.
  mockPrisma.user.findMany.mockResolvedValue([
    { id: VIEWER_ID, name: "Viewer", image: null },
    { id: PEER_A, name: "Alice", image: "https://img/a.jpg" },
    { id: PEER_B, name: "Bob", image: null },
  ]);

  // PlatformPosts. Peer A is the top performer; the viewer is in the middle.
  // Money-shaped columns are DELIBERATELY ABSENT from the select — but even a
  // leak would be caught by assertNoMoneyKeys.
  mockPrisma.platformPost.findMany.mockResolvedValue([
    // Peer A: 2 videos, 10000 views, high engagement.
    {
      id: "a1",
      platform: "INSTAGRAM",
      mediaUrl: "https://t/a1.jpg",
      caption: "A1",
      viewCount: 6000,
      likeCount: 600,
      commentCount: 100,
      postedAt: new Date("2026-01-01T00:00:00Z"),
      connectedAccount: { userId: PEER_A },
    },
    {
      id: "a2",
      platform: "TIKTOK",
      mediaUrl: "https://t/a2.jpg",
      caption: "A2",
      viewCount: 4000,
      likeCount: 300,
      commentCount: 100,
      postedAt: new Date("2026-01-08T00:00:00Z"),
      connectedAccount: { userId: PEER_A },
    },
    // Viewer: 1 video, 5000 views.
    {
      id: "v1",
      platform: "INSTAGRAM",
      mediaUrl: null,
      caption: "V1",
      viewCount: 5000,
      likeCount: 100,
      commentCount: 50,
      postedAt: new Date("2026-01-05T00:00:00Z"),
      connectedAccount: { userId: VIEWER_ID },
    },
    // Peer B: 1 video, 1000 views.
    {
      id: "b1",
      platform: "TIKTOK",
      mediaUrl: null,
      caption: "B1",
      viewCount: 1000,
      likeCount: 10,
      commentCount: 5,
      postedAt: new Date("2026-01-03T00:00:00Z"),
      connectedAccount: { userId: PEER_B },
    },
  ]);

  // Followers per member (connected accounts).
  mockPrisma.connectedAccount.findMany.mockResolvedValue([
    { userId: PEER_A, followersCount: 50000 },
    { userId: VIEWER_ID, followersCount: 12000 },
    { userId: PEER_B, followersCount: 800 },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: act as the session user (no impersonation) — mirrors the real
  // resolveActingUserId fallback when there is no impersonation cookie.
  mockResolveActingUserId.mockImplementation(async (uid?: string) => ({
    actingUserId: uid ?? null,
    impersonating: false,
    error: null,
  }));
});

// ───────────────────────────── SECURITY ───────────────────────────────────

describe("members-view — SECURITY guard", () => {
  it("returns 401 when unauthenticated (no session)", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await call();
    expect(res.status).toBe(401);
    // No DB work happens once auth fails.
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the org does not exist", async () => {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: VIEWER_ID } },
      userId: VIEWER_ID,
      error: null,
    });
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const res = await call();
    expect(res.status).toBe(404);
    // Membership is never checked for a non-existent org.
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the org is NOT a COMMUNITY (e.g. a plain brand)", async () => {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: VIEWER_ID } },
      userId: VIEWER_ID,
      error: null,
    });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: COMMUNITY_ID,
      orgType: "BRAND",
      brandName: "Acme",
      name: "Acme",
    });

    const res = await call();
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("returns 403 when the authenticated caller is NOT a member", async () => {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "outsider" } },
      userId: "outsider",
      error: null,
    });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: COMMUNITY_ID,
      orgType: "COMMUNITY",
      brandName: "The Pod",
      name: "The Pod",
    });
    // No membership row for this caller.
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await call();
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/not a member/i);
    // No member aggregation runs for a denied caller.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("checks membership using the SESSION userId, not a client value", async () => {
    seedHealthyCommunity();
    await call();

    // The membership lookup is keyed on the session userId for THIS community.
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: COMMUNITY_ID, creatorId: VIEWER_ID },
        },
      }),
    );
  });

  it("returns 200 for a valid member", async () => {
    seedHealthyCommunity();
    const res = await call();
    expect(res.status).toBe(200);
  });
});

// ───────────────────────────── MONEY PRIVACY ──────────────────────────────

describe("members-view — impersonation (Bugbot #233)", () => {
  it("acts as the impersonated creator while a leader is viewing-as", async () => {
    seedHealthyCommunity();
    // The SESSION is the community LEADER (NOT a member of their own community).
    // resolveActingUserId returns the impersonated creator (VIEWER_ID, who IS a
    // member) — so membership + ranking must use the creator, not the leader.
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-1" } },
      userId: "leader-1",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER_ID,
      impersonating: true,
      error: null,
    });

    const res = await call();
    expect(res.status).toBe(200);
    // Membership was checked for the impersonated creator, never the leader.
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: COMMUNITY_ID, creatorId: VIEWER_ID },
        },
      }),
    );
  });
});

describe("members-view — MONEY privacy", () => {
  it("response contains ZERO money-shaped keys", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = await res.json();
    assertNoMoneyKeys(body);
  });

  it("never reads any money-bearing Prisma model on this path", async () => {
    seedHealthyCommunity();
    await call();

    expect(mockPrisma.payment.groupBy).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.aggregate).not.toHaveBeenCalled();
  });

  it("does not select any pay/earnings column from platformPost", async () => {
    seedHealthyCommunity();
    await call();

    const select = mockPrisma.platformPost.findMany.mock.calls[0]?.[0]?.select ?? {};
    const selectedKeys = Object.keys(select).map((k) => k.toLowerCase());
    for (const k of selectedKeys) {
      expect(k.includes("payment")).toBe(false);
      expect(k.includes("earnings")).toBe(false);
      expect(k.includes("override")).toBe(false);
      expect(k.includes("snapshot")).toBe(false);
      expect(k.includes("bonus")).toBe(false);
    }
  });
});

// ───────────────────────────── LEADERBOARD ────────────────────────────────

describe("members-view — leaderboard + viewer flag", () => {
  it("ranks members by total views (desc) with 1-based ranks", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      leaderboard: Array<{
        rank: number;
        creatorId: string;
        totalViews: number;
        isViewer: boolean;
      }>;
    };

    const lb = body.leaderboard;
    // Peer A (10000) > Viewer (5000) > Peer B (1000).
    expect(lb.map((r) => r.creatorId)).toEqual([PEER_A, VIEWER_ID, PEER_B]);
    expect(lb.map((r) => r.rank)).toEqual([1, 2, 3]);
    // Sorted strictly descending by totalViews.
    for (let i = 1; i < lb.length; i++) {
      expect(lb[i - 1].totalViews).toBeGreaterThanOrEqual(lb[i].totalViews);
    }
  });

  it("flags exactly one row as the viewer and reports viewerRank", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      viewerRank: number | null;
      leaderboard: Array<{ creatorId: string; rank: number; isViewer: boolean }>;
    };

    const flagged = body.leaderboard.filter((r) => r.isViewer);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].creatorId).toBe(VIEWER_ID);
    expect(body.viewerRank).toBe(flagged[0].rank);
    expect(body.viewerRank).toBe(2);
  });

  it("reconciles headline totals with the per-member rows", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      totalMembers: number;
      totalVideos: number;
      totalViews: number;
      leaderboard: Array<{ videoCount: number; totalViews: number }>;
    };

    expect(body.totalMembers).toBe(3);
    expect(body.totalViews).toBe(
      body.leaderboard.reduce((s, r) => s + r.totalViews, 0),
    );
    expect(body.totalVideos).toBe(
      body.leaderboard.reduce((s, r) => s + r.videoCount, 0),
    );
    // 10000 + 5000 + 1000.
    expect(body.totalViews).toBe(16000);
  });
});
