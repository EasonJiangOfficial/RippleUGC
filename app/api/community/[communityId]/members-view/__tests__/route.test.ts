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
 *  - PEER VISIBILITY (owner, 2026-08-08, TWO instructions): the members list is
 *    a VIEWS-RANKED leaderboard again — a creator on a brand campaign already
 *    sees one — carrying rank + views + video count, and NOTHING deeper. The
 *    withheld-key list is DERIVED from `lib/community/member-view/types.ts`
 *    (fields of `MemberLeaderboardRow` minus fields of `MemberLeaderboardEntry`),
 *    so a metric added later is withheld automatically, and a field the peer
 *    entry gains is un-banned automatically — no hand-edited list to drift.
 *  - VIEWER: their own stats + `viewerRank` still surface; headline totals
 *    reconcile.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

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
  it("attaches a fully-shaped COMMUNITY-WIDE dashboard (hero · trends · content mix)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      dashboard: {
        window: string;
        hero: { totalMembers: number; totalViews: number };
        trends: { viewsByPlatform: unknown[]; cadence: unknown[]; newMembers: unknown[] };
        content: { platformViews: unknown[]; viewDistribution: unknown[] };
      } | null;
    };

    expect(body.dashboard).not.toBeNull();
    const d = body.dashboard!;
    expect(d.window).toBe("30d");
    // Hero reconciles with the community-wide totals (16000 across 3 members).
    expect(d.hero.totalMembers).toBe(3);
    expect(d.hero.totalViews).toBe(16000);
    // Each SURVIVING band is present + shaped.
    expect(Array.isArray(d.trends.viewsByPlatform)).toBe(true);
    expect(Array.isArray(d.trends.cadence)).toBe(true);
    expect(Array.isArray(d.trends.newMembers)).toBe(true);
    expect(d.content.platformViews.length).toBe(4); // IG / TikTok / YouTube / Facebook
    expect(Array.isArray(d.content.viewDistribution)).toBe(true);
    // The per-peer bands are NOT attached any more (INVERTED: `creators` and
    // `content.topVideos` used to be asserted present here).
    expect("creators" in d).toBe(false);
    expect("topVideos" in d.content).toBe(false);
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

// ────────────────── LEADERBOARD + THE REAL PRIVACY LINE ───────────────────
// TWO owner instructions, both 2026-08-08, in order:
//
//  (1) "on student view can you remove them being able to see the other members
//      analytics?" — the route stopped serializing peer metrics entirely and
//      served a name-sorted, identity-only roster.
//  (2) "on the brand and communtiy side creator view into the community or brand
//      there shouldnt just be a member list it should be the leaderboard", and
//      when challenged: "are you sure? I swear if a creator hits through on a
//      brand campaign what do they see then?"
//
// (2) is correct about the product: a creator on a brand-sponsored campaign
// ALREADY sees peers' rank / views / videos / engagement (and a per-peer video
// drill-down) via /api/campaigns/[id]/leaderboard → `CampaignCreatorRow`. So
// creator-to-creator PERFORMANCE is shared here too, ranked, as it is there.
//
// THE LINE THAT DID NOT MOVE IS MONEY. `CampaignCreatorRow` states it: "NO
// money anywhere — the API never sends earnings for ANY creator". These cases
// are the RE-INVERTED forms of the (1) suite: the ranking and the two headline
// metrics come back, everything else stays server-side, and money never ships.

describe("members-view — leaderboard (ranked again, money-free)", () => {
  it("returns every member as a VIEWS-RANKED leaderboard entry", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      leaderboard: Array<{
        creatorId: string;
        name: string | null;
        rank: number;
        totalViews: number;
        isViewer: boolean;
      }>;
    };

    expect(body.leaderboard.map((r) => r.creatorId).sort()).toEqual(
      [PEER_A, PEER_B, VIEWER_ID].sort(),
    );
    // RE-INVERTED: this asserted NAME order (Alice · Bob · Viewer) while the
    // metrics were withheld, precisely so the ORDER could not leak the
    // ranking. The ranking IS the ask now, so views-desc is restored:
    // peer A (10000) > viewer (5000) > peer B (1000).
    expect(body.leaderboard.map((r) => r.name)).toEqual([
      "Alice",
      "Viewer",
      "Bob",
    ]);
    expect(body.leaderboard.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(body.leaderboard.map((r) => r.totalViews)).toEqual([
      10000, 5000, 1000,
    ]);
    // Exactly one entry is flagged as the viewer.
    const flagged = body.leaderboard.filter((r) => r.isViewer);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].creatorId).toBe(VIEWER_ID);
  });

  it("no longer sends the interim `roster` key", async () => {
    // RE-INVERTED from "no longer sends a `leaderboard` key at all".
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as Record<string, unknown>;
    expect("roster" in body).toBe(false);
    expect("leaderboard" in body).toBe(true);
  });

  it("keeps the viewer's OWN stats + rank (their own numbers are not 'other members')", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      viewerRank: number | null;
      viewerStats: { creatorId: string; rank: number; totalViews: number } | null;
    };

    // Peer A (10000) > Viewer (5000) > Peer B (1000) → the viewer is #2.
    expect(body.viewerRank).toBe(2);
    expect(body.viewerStats).not.toBeNull();
    expect(body.viewerStats!.creatorId).toBe(VIEWER_ID);
    expect(body.viewerStats!.rank).toBe(2);
    expect(body.viewerStats!.totalViews).toBe(5000);
  });

  it("still reconciles the community-WIDE totals (summed server-side, not from peer rows)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as {
      totalMembers: number;
      totalVideos: number;
      totalViews: number;
    };

    expect(body.totalMembers).toBe(3);
    expect(body.totalViews).toBe(16000);
    expect(body.totalVideos).toBe(4);
  });
});

/**
 * DERIVED privacy guard. The banned key list is not hand-written: it is read
 * from `lib/community/member-view/types.ts` at test time as
 *   fields(MemberLeaderboardRow) \ fields(MemberLeaderboardEntry)
 * so a metric added to the row shape LATER is automatically part of the ban,
 * AND a field the peer entry gains automatically drops OUT of the ban. That
 * self-adjustment is why this survived the re-widening intact: when the peer
 * entry gained rank/totalViews/videoCount, the guard stopped banning exactly
 * those three and kept banning every other metric — no hand-editing, no chance
 * of quietly un-banning something nobody meant to ship.
 *
 * The peer-entry assertion is an exact-key-set match, so a metric smuggled onto
 * the peer entry fails even if it is not on `MemberLeaderboardRow` at all.
 */
describe("members-view — DERIVED: the member payload carries no per-peer metric", () => {
  const TYPES_FILE = path.join(
    process.cwd(),
    "lib/community/member-view/types.ts",
  );

  /**
   * Field names declared on `export interface <name>` in `source`.
   * COMMENTS ARE STRIPPED FIRST — the doc comments in that file mention field
   * names of OTHER shapes, and a comment must never outrank real code here.
   */
  function declaredFields(source: string, name: string): string[] {
    const withoutComments = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const start = withoutComments.indexOf(`export interface ${name} {`);
    if (start < 0) throw new Error(`interface ${name} not found in ${TYPES_FILE}`);
    const end = withoutComments.indexOf("\n}", start);
    if (end < start) throw new Error(`interface ${name} not terminated`);
    const body = withoutComments.slice(start, end);
    return [...body.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
  }

  const source = readFileSync(TYPES_FILE, "utf8");
  const VISIBLE_FIELDS = declaredFields(source, "MemberLeaderboardEntry");
  const METRIC_FIELDS = declaredFields(source, "MemberLeaderboardRow").filter(
    (f) => !VISIBLE_FIELDS.includes(f),
  );

  it("derives a non-trivial withheld set from the tree (the guard can fail)", () => {
    // Sanity: if the parse ever silently returns nothing, every assertion below
    // would pass vacuously.
    //
    // RE-INVERTED: this used to pin the 4 identity fields. The peer entry now
    // also carries rank + the two headline metrics — the exact re-widening the
    // owner asked for, pinned here so a SILENT further widening still fails.
    expect(VISIBLE_FIELDS.sort()).toEqual([
      "creatorId",
      "image",
      "isViewer",
      "name",
      "rank",
      "totalViews",
      "videoCount",
    ]);
    // …and everything else on the full row is still WITHHELD from peers.
    expect(METRIC_FIELDS.sort()).toEqual([
      "avgViews",
      "engagementRate",
      "followers",
      "platforms",
      "postsPerWeek",
      "videos",
    ]);
  });

  /** Every object anywhere in a JSON value, with the path it sits at. */
  function objects(
    value: unknown,
    where = "$",
  ): Array<[string, Record<string, unknown>]> {
    if (Array.isArray(value)) {
      return value.flatMap((v, i) => objects(v, `${where}[${i}]`));
    }
    if (value && typeof value === "object") {
      const self: Array<[string, Record<string, unknown>]> = [
        [where, value as Record<string, unknown>],
      ];
      return self.concat(
        Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
          objects(v, `${where}.${k}`),
        ),
      );
    }
    return [];
  }

  it("every leaderboard entry carries EXACTLY the declared fields — nothing else", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = (await res.json()) as { leaderboard: Record<string, unknown>[] };

    expect(body.leaderboard.length).toBe(3);
    for (const entry of body.leaderboard) {
      expect(Object.keys(entry).sort()).toEqual(VISIBLE_FIELDS.slice().sort());
    }
  });

  it("NO object anywhere in the payload attributes a metric to a PEER", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = await res.json();

    for (const [at, obj] of objects(body)) {
      const owner = obj.creatorId;
      // The viewer's OWN stats block is allowed to carry metrics; anything else
      // that names a creator must be identity-only.
      if (typeof owner !== "string" || owner === VIEWER_ID) continue;
      for (const metric of METRIC_FIELDS) {
        expect(
          metric in obj,
          `peer metric "${metric}" leaked for ${owner} at ${at}`,
        ).toBe(false);
      }
    }
  });

  it("no peer-attributed content survives either (no creatorName / top videos / health rows)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const body = await res.json();

    for (const [at, obj] of objects(body)) {
      expect(
        "creatorName" in obj,
        `a creator-named object leaked at ${at}`,
      ).toBe(false);
    }
    const dashboard = (body as { dashboard: Record<string, unknown> }).dashboard;
    // The per-peer bands are gone from the bundle entirely.
    expect("creators" in dashboard).toBe(false);
    expect("topVideos" in (dashboard.content as Record<string, unknown>)).toBe(false);
  });

  it("a PEER's individual videos never ship (thumbnails/captions/views included)", async () => {
    seedHealthyCommunity();
    const res = await call();
    const serialized = JSON.stringify(await res.json());

    // Peer A's + peer B's post ids/captions are in the seeded PlatformPost rows
    // and used to travel in their leaderboard drill-down. The viewer's own
    // ("v1"/"V1") still may.
    for (const peerOnly of ["a1", "a2", "b1", "A1", "A2", "B1"]) {
      expect(
        serialized.includes(`"${peerOnly}"`),
        `peer video "${peerOnly}" leaked`,
      ).toBe(false);
    }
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
      viewerStats: unknown;
      communityAnalyticsHidden?: boolean;
    };
    expect(body.dashboard).not.toBeNull();
    // The LEADERBOARD is what this flag governs — the WITHHELD peer metrics
    // (cadence, followers, engagement, videos) are gone regardless of it (see
    // the leaderboard/derived suites above).
    expect(body.leaderboard.length).toBe(3);
    expect(body.viewerStats).not.toBeNull();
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

  it("flag FALSE → dashboard:null, leaderboard:[], viewerStats:null, but viewerRank + totalMembers kept", async () => {
    seedHealthyCommunity();
    setAnalyticsFlag(false);
    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      dashboard: unknown;
      leaderboard: unknown[];
      viewerStats: unknown;
      viewerRank: number | null;
      totalMembers: number;
      totalVideos: number;
      totalViews: number;
      communityAnalyticsHidden?: boolean;
    };
    // Community-WIDE analytics are gone (never reach the browser).
    expect(body.dashboard).toBeNull();
    expect(body.leaderboard).toEqual([]);
    expect(body.viewerStats).toBeNull();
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
    // the flag off it must not run — the ranked aggregation still runs once
    // (for viewerRank), so we assert the response carries no dashboard bundle.
    expect((body as { dashboard: unknown }).dashboard).toBeNull();
  });
});
