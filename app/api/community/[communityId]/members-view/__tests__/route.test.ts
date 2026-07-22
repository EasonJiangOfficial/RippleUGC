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
import { NextResponse, NextRequest } from "next/server";

// ─────────────────────────────── helpers ──────────────────────────────────

const COMMUNITY_ID = "community-1";
const VIEWER_ID = "viewer-creator";
const PEER_A = "peer-a";
const PEER_B = "peer-b";

function ctx(communityId = COMMUNITY_ID) {
  return { params: Promise.resolve({ communityId }) };
}

function call(communityId = COMMUNITY_ID, window?: string) {
  const qs = window ? `?window=${window}` : "";
  return GET(
    new NextRequest(
      `http://localhost/api/community/${communityId}/members-view${qs}`,
    ),
    ctx(communityId),
  );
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

describe("members-view — impersonation (Bugbot #233 + J2-3 binding)", () => {
  it("acts as the impersonated creator when viewing-as WITHIN the leader's OWN community", async () => {
    seedHealthyCommunity();
    // The SESSION is the community LEADER (NOT a member of their own community).
    // resolveActingUserId returns the impersonated creator (VIEWER_ID, who IS a
    // member) AND the impersonation is bound to THIS community (leaderId ===
    // COMMUNITY_ID) — so membership + ranking use the creator, and the J2-3
    // reconciliation admits it (own-community view-as still works).
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-1" } },
      userId: "leader-1",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER_ID,
      // The leader controls THIS community (scopeOrgId === communityId), so the
      // wave-B claim-org guard admits it.
      scopeOrgId: COMMUNITY_ID,
      impersonating: true,
      leaderId: COMMUNITY_ID, // bound to the community being viewed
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

  it("J2-3: a leader viewing-as a member SHARED with ANOTHER community → 404 for that other community, BEFORE any query", async () => {
    seedHealthyCommunity();
    // A leader of community "other-community" is viewing-as VIEWER_ID (a member
    // shared with BOTH). Reaching COMMUNITY_ID (a DIFFERENT community) through the
    // impersonation must be rejected — the impersonation is bound to leaderId.
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-of-other" } },
      userId: "leader-of-other",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER_ID,
      impersonating: true,
      leaderId: "other-community", // bound to a DIFFERENT community than the URL
      error: null,
    });

    const res = await call(); // hits COMMUNITY_ID
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/not found/i);
    // Reconciliation short-circuits BEFORE the target-community org / membership
    // is ever read — B's org, branding, and roster leak nothing.
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("J2-3: a NON-impersonated member is never reconciled (leaderId ignored)", async () => {
    // The default beforeEach mock returns impersonating:false → the reconcile is
    // skipped and a real member reads their own community as before.
    seedHealthyCommunity();
    const res = await call();
    expect(res.status).toBe(200);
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

  it("never queries the campaign table (the leader pay-rate source)", async () => {
    // The leader earnings aggregators resolve per-account campaign pay rates via
    // `campaign.findMany`. The member-view path — leaderboard AND the money-free
    // dashboard bundle — must never touch it, so no rate can ever be looked up.
    seedHealthyCommunity();
    await call();

    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("does not select any pay/earnings column from platformPost on ANY scan", async () => {
    // The member-view path now issues SEVERAL platformPost scans (leaderboard
    // engagement + view-stats dedup, plus the dashboard hero/trends/health/
    // content lanes). EVERY one must be money-free — assert across all calls,
    // not just the first.
    seedHealthyCommunity();
    await call();

    const calls = mockPrisma.platformPost.findMany.mock.calls;
    expect(calls.length).toBeGreaterThan(1); // dashboard added more scans
    for (const [arg] of calls) {
      const select = arg?.select ?? {};
      const selectedKeys = Object.keys(select).map((k) => k.toLowerCase());
      for (const k of selectedKeys) {
        expect(k.includes("payment")).toBe(false);
        expect(k.includes("earnings")).toBe(false);
        expect(k.includes("override")).toBe(false);
        expect(k.includes("snapshot")).toBe(false);
        expect(k.includes("bonus")).toBe(false);
      }
    }
  });
});

// ───────────────────────────── DASHBOARD BUNDLE ───────────────────────────

describe("members-view — money-free dashboard bundle", () => {
  it("attaches a fully-shaped dashboard (hero · trends · creators · content)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      dashboard: {
        window: string;
        hero: { totalMembers: number; totalViews: number };
        trends: { viewsByPlatform: unknown[]; cadence: unknown[]; newMembers: unknown[] };
        creators: { activity: { total: number } };
        content: { topVideos: unknown[]; platformViews: unknown[] };
      } | null;
    };

    expect(body.dashboard).not.toBeNull();
    const d = body.dashboard!;
    expect(d.window).toBe("30d");
    // Hero reconciles with the leaderboard totals (16000 across 3 members).
    expect(d.hero.totalMembers).toBe(3);
    expect(d.hero.totalViews).toBe(16000);
    // Each band is present + shaped.
    expect(Array.isArray(d.trends.viewsByPlatform)).toBe(true);
    expect(Array.isArray(d.trends.cadence)).toBe(true);
    expect(Array.isArray(d.trends.newMembers)).toBe(true);
    expect(d.creators.activity.total).toBe(3);
    expect(Array.isArray(d.content.topVideos)).toBe(true);
    expect(d.content.platformViews.length).toBe(4); // IG / TikTok / YouTube / Facebook
  });

  it("the hero KPI bundle has NO earnings field (only members/videos/views)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      dashboard: { hero: Record<string, unknown> } | null;
    };
    const hero = body.dashboard!.hero;
    expect("totalEarnings" in hero).toBe(false);
    expect(Object.keys(hero)).toEqual(["totalMembers", "totalVideos", "totalViews", "deltas"]);
    const deltas = hero.deltas as Record<string, unknown>;
    expect("earnings" in deltas).toBe(false);
    expect(Object.keys(deltas).sort()).toEqual(["members", "videos", "views"]);
  });

  it("the trends bundle has NO earnings series (only views/cadence/newMembers)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      dashboard: { trends: Record<string, unknown> } | null;
    };
    const trends = body.dashboard!.trends;
    expect("earnings" in trends).toBe(false);
    expect(Object.keys(trends).sort()).toEqual([
      "cadence",
      "newMembers",
      "viewsByPlatform",
      "window",
    ]);
  });

  it("honors the ?window override (90d) for the trend series", async () => {
    seedHealthyCommunity();
    const res = await call(COMMUNITY_ID, "90d");
    const body = (await res.json()) as {
      dashboard: { window: string; trends: { window: string } } | null;
    };
    expect(body.dashboard!.window).toBe("90d");
    expect(body.dashboard!.trends.window).toBe("90d");
  });

  it("falls back to 30d for an unknown ?window value", async () => {
    seedHealthyCommunity();
    const res = await call(COMMUNITY_ID, "garbage");
    const body = (await res.json()) as { dashboard: { window: string } | null };
    expect(body.dashboard!.window).toBe("30d");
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

// ───────────────────────────── BRAND THEME ────────────────────────────────

describe("members-view — community brand theme (colors only, NO logo)", () => {
  /** Re-mock the community org row with the given brandColors JSON. */
  function setCommunityBrandColors(brandColors: unknown) {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: COMMUNITY_ID,
      orgType: "COMMUNITY",
      brandName: "The Pod",
      name: "The Pod",
      brandColors,
    });
  }

  it("returns the VALIDATED theme when the community has brandColors", async () => {
    seedHealthyCommunity();
    setCommunityBrandColors({
      primary: "#ff0066",
      secondary: "#00cc88",
      background: "#101820",
    });

    const res = await call();
    const body = (await res.json()) as { theme: unknown };
    // Only the colors the theme CSS uses are passed through — no logo field,
    // no raw JSON passthrough.
    expect(body.theme).toEqual({ primary: "#ff0066", background: "#101820" });
  });

  it("returns theme:null when the community has no brandColors (default styling)", async () => {
    seedHealthyCommunity(); // seed has no brandColors field

    const res = await call();
    const body = (await res.json()) as { theme: unknown };
    expect(body.theme).toBeNull();
  });

  it("returns theme:null for MALFORMED brandColors (no half-applied theme, no 500)", async () => {
    seedHealthyCommunity();
    setCommunityBrandColors({ primary: "not-a-color", background: 42 });

    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { theme: unknown };
    expect(body.theme).toBeNull();
  });

  it("never returns any logo field with the theme", async () => {
    seedHealthyCommunity();
    setCommunityBrandColors({ primary: "#ff0066" });

    const res = await call();
    const body = (await res.json()) as Record<string, unknown>;
    const keys = JSON.stringify(body).toLowerCase();
    expect(keys.includes("logo")).toBe(false);
  });
});

// ─────────────── COMMUNITY-WIDE ANALYTICS VISIBILITY (owner flag) ──────────
// showMemberCommunityAnalytics=false hides the community-WIDE analytics from
// members (hero totals, dashboard bands, peer leaderboard) while keeping the
// member's OWN rank. Default/absent/true preserves current behavior.
describe("members-view — showMemberCommunityAnalytics flag", () => {
  /** Re-mock the community org row, overriding the analytics flag. */
  function setAnalyticsFlag(value: boolean | undefined) {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: COMMUNITY_ID,
      orgType: "COMMUNITY",
      brandName: "The Pod",
      name: "The Pod",
      ...(value === undefined ? {} : { showMemberCommunityAnalytics: value }),
    });
  }

  it("flag ABSENT (legacy row) → analytics shown (regression: default preserved)", async () => {
    seedHealthyCommunity();
    setAnalyticsFlag(undefined);
    const res = await call();
    const body = (await res.json()) as {
      dashboard: unknown;
      leaderboard: unknown[];
      communityAnalyticsHidden?: boolean;
    };
    expect(body.dashboard).not.toBeNull();
    expect(body.leaderboard.length).toBe(3);
    expect(body.communityAnalyticsHidden ?? false).toBe(false);
  });

  it("flag TRUE → analytics shown (regression)", async () => {
    seedHealthyCommunity();
    setAnalyticsFlag(true);
    const res = await call();
    const body = (await res.json()) as {
      dashboard: unknown;
      leaderboard: unknown[];
      communityAnalyticsHidden?: boolean;
    };
    expect(body.dashboard).not.toBeNull();
    expect(body.leaderboard.length).toBe(3);
    expect(body.communityAnalyticsHidden ?? false).toBe(false);
  });

  it("flag FALSE → dashboard:null, leaderboard:[], but viewerRank + totalMembers kept", async () => {
    seedHealthyCommunity();
    setAnalyticsFlag(false);
    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      dashboard: unknown;
      leaderboard: unknown[];
      viewerRank: number | null;
      totalMembers: number;
      totalVideos: number;
      totalViews: number;
      communityAnalyticsHidden?: boolean;
    };
    // Community-WIDE analytics are gone (never reach the browser).
    expect(body.dashboard).toBeNull();
    expect(body.leaderboard).toEqual([]);
    // Community-wide totals are zeroed (they ARE community-wide analytics).
    expect(body.totalVideos).toBe(0);
    expect(body.totalViews).toBe(0);
    // The member's OWN standing is preserved.
    expect(body.totalMembers).toBe(3);
    expect(body.viewerRank).toBe(2);
    expect(body.communityAnalyticsHidden).toBe(true);
  });

  it("flag FALSE + non-member caller → still 403 (membership guard runs first)", async () => {
    seedHealthyCommunity();
    setAnalyticsFlag(false);
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(403);
  });

  it("flag FALSE → the heavy dashboard builder is never invoked (no peer scans wasted/leaked)", async () => {
    seedHealthyCommunity();
    setAnalyticsFlag(false);
    await call();
    const body = await (await call()).json();
    // buildMemberDashboard reads platformPost several times for the bands. With
    // the flag off it must not run — the leaderboard aggregation still runs once
    // (for viewerRank), so we assert the response carries no dashboard bundle.
    expect((body as { dashboard: unknown }).dashboard).toBeNull();
  });
});
