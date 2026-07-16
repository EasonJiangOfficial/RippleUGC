/**
 * Integration + stress tests for GET /api/campaigns/[id]/program-leaderboard.
 *
 * Validates:
 *  - Auth: 401 unauthenticated, 403 non-member, 200 for owner/brand/member
 *  - Input validation: invalid ?view param -> 400
 *  - Edge cases: campaign not found, not-a-brand campaign, empty program
 *  - Creators view: aggregation across every Campaign row for the brand,
 *    ranking by totalViews desc, distinct-handle dedup
 *  - Videos view: top-25 cap, ordering by views desc, platform URL builder
 *  - Image resolution is delegated to resolveDisplayImage
 *  - Stress: 500 creators × 4 posts × 2 targets (8000 target rows) completes
 *    fast, returns correct ranks and totals
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock session ──────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

// ── Mock impersonation-aware acting-user resolver ──────────────────────────
// The route calls resolveActingUserId(sessionUserId). By default we echo the
// session user with impersonating:false — the exact non-impersonation
// passthrough the real resolver produces when there is no cookie — so every
// pre-existing owner/brand/member test is behaviourally unchanged. The
// impersonation-scope tests override this to return a DIFFERENT actingUserId
// with impersonating:true (a leader "viewing as" a member).
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  campaign: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  brandMembership: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  brandTeamMember: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
  },
  scheduledPost: {
    findMany: vi.fn(),
  },
  postTarget: {
    findMany: vi.fn(),
  },
  payment: {
    findMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Mock image resolver (identity passthrough) ────────────────────────────
const mockResolveDisplayImage = vi.hoisted(() =>
  vi.fn(async (v: string | null) => v),
);
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => mockResolveDisplayImage(v),
}));

import { GET } from "@/app/api/campaigns/[id]/program-leaderboard/route";

// ── Helpers ───────────────────────────────────────────────────────────────
function makeRequest(view?: string): NextRequest {
  const qs = view ? `?view=${view}` : "";
  return new NextRequest(`http://localhost/api/campaigns/camp-1/program-leaderboard${qs}`);
}

const authedSession = {
  session: { user: { id: "user-1" } },
  userId: "user-1",
  error: null,
};

const brandCampaign = {
  brandId: "brand-1",
  userId: "creator-1",
};

function stubOwnerAccess() {
  mockRequireSession.mockResolvedValue({
    ...authedSession,
    userId: "creator-1",
  });
  mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
}

function stubMemberAccess() {
  mockRequireSession.mockResolvedValue({
    ...authedSession,
    userId: "creator-2",
  });
  mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
}

function stubBrandAccess() {
  mockRequireSession.mockResolvedValue({
    ...authedSession,
    userId: "brand-1",
  });
  mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveDisplayImage.mockImplementation(async (v) => v);
  // Default acting-user: no impersonation, act as the session user (echo the
  // sessionUserId the route passes in). Impersonation tests override this.
  mockResolveActingUserId.mockImplementation(async (sessionUserId: string) => ({
    actingUserId: sessionUserId,
    impersonating: false,
    error: null,
  }));
  mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null);
  // Money-visibility role lookup — default "no team role" (an ordinary roster
  // member). The money-gating tests override this per case.
  mockPrisma.brandTeamMember.findUnique.mockResolvedValue(null);
  mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([
    { id: "camp-brand" },
    { id: "camp-creator-1" },
    { id: "camp-creator-2" },
  ]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.payment.findMany.mockResolvedValue([]);
});

// ───────────────────────────────────────────────────────────────────────────
// Auth
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · auth", () => {
  it("returns 401 when unauthenticated", async () => {
    const unauthorized = new Response(null, { status: 401 });
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: unauthorized,
    });
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res).toBe(unauthorized);
  });

  it("returns 403 when caller is neither owner, brand, nor member", async () => {
    mockRequireSession.mockResolvedValue({
      ...authedSession,
      userId: "outsider",
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/Not a member/i);
  });

  it("allows the campaign owner through", async () => {
    stubOwnerAccess();
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(200);
  });

  it("allows the brand itself through", async () => {
    stubBrandAccess();
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(200);
  });

  it("allows a BrandMembership holder through", async () => {
    stubMemberAccess();
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(200);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Edge cases
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · edge cases", () => {
  it("returns 400 for an unknown view value", async () => {
    mockRequireSession.mockResolvedValue(authedSession);
    const res = await GET(makeRequest("garbage"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("defaults to creators view when ?view is omitted", async () => {
    stubBrandAccess();
    const res = await GET(makeRequest(), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalled();
  });

  it("returns 404 when the campaign does not exist", async () => {
    mockRequireSession.mockResolvedValue(authedSession);
    mockPrisma.campaign.findUnique.mockResolvedValue(null);
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 404 when the campaign has no brandId", async () => {
    mockRequireSession.mockResolvedValue(authedSession);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: null,
      userId: "creator-1",
    });
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns an empty array when the program has no campaigns at all", async () => {
    stubBrandAccess();
    mockPrisma.campaign.findMany.mockResolvedValue([]);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Creators view
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · creators view", () => {
  beforeEach(() => {
    stubBrandAccess();
  });

  it("aggregates videoCount and totalViews per creator, ranked desc", async () => {
    // Creator list comes from BrandMembership (includes creators with zero
    // posts); post stats layer on top aggregated by post.userId.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        joinedAt: new Date("2026-01-01T00:00:00Z"),
        creator: {
          id: "creator-a",
          name: "Alice",
          email: "alice@test.com",
          image: "https://a.example/pic",
          connectedAccounts: [
            { platform: "INSTAGRAM", username: "alice_ig" },
            { platform: "TIKTOK", username: "alice_tt" },
            { platform: "INSTAGRAM", username: "alice_ig" }, // duplicate
          ],
        },
      },
      {
        creatorId: "creator-b",
        joinedAt: new Date("2026-01-02T00:00:00Z"),
        creator: {
          id: "creator-b",
          name: "Bob",
          email: "bob@test.com",
          image: null,
          connectedAccounts: [{ platform: "TIKTOK", username: "bob_tt" }],
        },
      },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        targets: [{ viewCount: 1000 }, { viewCount: 500 }],
      },
      {
        userId: "creator-a",
        targets: [{ viewCount: 2000 }],
      },
      {
        userId: "creator-b",
        targets: [{ viewCount: 100 }],
      },
    ]);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      rank: 1,
      creatorId: "creator-a",
      name: "Alice",
      videoCount: 2,
      totalViews: 3500,
    });
    expect(body[0].handles).toEqual(
      expect.arrayContaining([
        { platform: "INSTAGRAM", username: "alice_ig" },
        { platform: "TIKTOK", username: "alice_tt" },
      ]),
    );
    // Dedup — instagram handle only appears once
    const igCount = body[0].handles.filter(
      (h: { platform: string }) => h.platform === "INSTAGRAM",
    ).length;
    expect(igCount).toBe(1);

    expect(body[1]).toMatchObject({
      rank: 2,
      creatorId: "creator-b",
      videoCount: 1,
      totalViews: 100,
    });
  });

  it("handles posts with null viewCount as 0 views", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        joinedAt: new Date("2026-01-01T00:00:00Z"),
        creator: {
          id: "creator-a",
          name: "Alice",
          email: "alice@test.com",
          image: null,
          connectedAccounts: [],
        },
      },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        targets: [{ viewCount: null }, { viewCount: null }],
      },
    ]);
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();
    expect(body[0].totalViews).toBe(0);
    expect(body[0].videoCount).toBe(1);
  });

  it("only aggregates across campaigns for this brand (query scoping)", async () => {
    await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const call = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(call.where.campaignId.in).toEqual([
      "camp-brand",
      "camp-creator-1",
      "camp-creator-2",
    ]);
    expect(call.where.status).toBe("PUBLISHED");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Videos view
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · videos view", () => {
  beforeEach(() => {
    stubBrandAccess();
  });

  it("builds Instagram and TikTok URLs and orders by views desc", async () => {
    mockPrisma.postTarget.findMany.mockResolvedValue([
      {
        platformPostId: "IG_ABC",
        publishedAt: new Date("2026-04-10T10:00:00Z"),
        viewCount: 5000,
        connectedAccount: { platform: "INSTAGRAM", username: "alice_ig" },
        scheduledPost: {
          id: "post-1",
          userId: "creator-a",
          video: { thumbnailPath: null },
          user: { name: "Alice", image: null },
        },
      },
      {
        platformPostId: "TT_XYZ",
        publishedAt: new Date("2026-04-11T10:00:00Z"),
        viewCount: 9000,
        connectedAccount: { platform: "TIKTOK", username: "bob_tt" },
        scheduledPost: {
          id: "post-2",
          userId: "creator-b",
          video: { thumbnailPath: null },
          user: { name: "Bob", image: null },
        },
      },
      {
        platformPostId: null,
        publishedAt: null,
        viewCount: 20,
        connectedAccount: { platform: "INSTAGRAM", username: "carl_ig" },
        scheduledPost: {
          id: "post-3",
          userId: "creator-c",
          video: { thumbnailPath: null },
          user: { name: "Carl", image: null },
        },
      },
    ]);

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(body).toHaveLength(3);
    expect(body[0]).toMatchObject({
      rank: 1,
      postId: "post-2",
      platform: "TIKTOK",
      username: "bob_tt",
      views: 9000,
      postUrl: "https://www.tiktok.com/@bob_tt/video/TT_XYZ",
    });
    expect(body[1]).toMatchObject({
      rank: 2,
      postId: "post-1",
      platform: "INSTAGRAM",
      postUrl: "https://www.instagram.com/reel/IG_ABC/",
    });
    expect(body[2]).toMatchObject({
      rank: 3,
      postId: "post-3",
      platformPostId: null,
      postUrl: null, // no platformPostId ⇒ no URL
    });
  });

  it("caps results at 25 videos even if the query returns 50", async () => {
    const targets = Array.from({ length: 50 }, (_, i) => ({
      platformPostId: `IG_${i}`,
      publishedAt: new Date("2026-04-10T10:00:00Z"),
      viewCount: 10_000 - i, // strictly decreasing so order is stable
      connectedAccount: { platform: "INSTAGRAM", username: `u${i}` },
      scheduledPost: {
        id: `post-${i}`,
        userId: `creator-${i}`,
        video: { thumbnailPath: null },
        user: { name: `User ${i}`, image: null },
      },
    }));
    mockPrisma.postTarget.findMany.mockResolvedValue(targets);

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(body).toHaveLength(25);
    expect(body[0].rank).toBe(1);
    expect(body[24].rank).toBe(25);
    // top entry should be the highest view count from the input
    expect(body[0].views).toBe(10_000);
  });

  it("treats null viewCount as 0 in the ranking", async () => {
    mockPrisma.postTarget.findMany.mockResolvedValue([
      {
        platformPostId: "IG_1",
        publishedAt: null,
        viewCount: null,
        connectedAccount: { platform: "INSTAGRAM", username: "u" },
        scheduledPost: {
          id: "p1",
          userId: "c1",
          video: { thumbnailPath: null },
          user: { name: "A", image: null },
        },
      },
    ]);
    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();
    expect(body[0].views).toBe(0);
  });

  it("filters to PUBLISHED posts inside program campaigns only", async () => {
    await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const call = mockPrisma.postTarget.findMany.mock.calls[0][0];
    expect(call.where.status).toBe("PUBLISHED");
    expect(call.where.scheduledPost.status).toBe("PUBLISHED");
    expect(call.where.scheduledPost.campaignId.in).toEqual([
      "camp-brand",
      "camp-creator-1",
      "camp-creator-2",
    ]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Image resolution delegation
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · image resolution", () => {
  it("calls resolveDisplayImage for every creator in the creators view", async () => {
    stubBrandAccess();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        joinedAt: new Date("2026-01-01T00:00:00Z"),
        creator: {
          id: "creator-a",
          name: "Alice",
          email: "alice@test.com",
          image: "avatars/alice/avatar.jpg",
          connectedAccounts: [],
        },
      },
      {
        creatorId: "creator-b",
        joinedAt: new Date("2026-01-02T00:00:00Z"),
        creator: {
          id: "creator-b",
          name: "Bob",
          email: "bob@test.com",
          image: "https://bob.example/pic",
          connectedAccounts: [],
        },
      },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        targets: [{ viewCount: 100 }],
      },
      {
        userId: "creator-b",
        targets: [{ viewCount: 50 }],
      },
    ]);
    mockResolveDisplayImage.mockImplementation(async (v) =>
      v === null ? null : `signed:${v}`,
    );

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(mockResolveDisplayImage).toHaveBeenCalledTimes(2);
    expect(body[0].image).toBe("signed:avatars/alice/avatar.jpg");
    expect(body[1].image).toBe("signed:https://bob.example/pic");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Stress test
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · stress", () => {
  it("handles 500 creators × multi-post aggregation under 500ms", async () => {
    stubBrandAccess();

    const CREATORS = 500;
    const POSTS_PER_CREATOR = 4;
    const TARGETS_PER_POST = 2;

    // Seed memberships for all 500 creators (creators view sources from here)
    const memberships = Array.from({ length: CREATORS }, (_, i) => ({
      creatorId: `creator-${i}`,
      joinedAt: new Date(2026, 0, 1 + (i % 28)),
      creator: {
        id: `creator-${i}`,
        name: `Creator ${i}`,
        email: `creator-${i}@test.com`,
        image: null,
        connectedAccounts: [
          { platform: "INSTAGRAM", username: `handle_${i}` },
        ],
      },
    }));
    mockPrisma.brandMembership.findMany.mockResolvedValue(memberships);

    const posts = [];
    for (let i = 0; i < CREATORS; i++) {
      for (let j = 0; j < POSTS_PER_CREATOR; j++) {
        posts.push({
          userId: `creator-${i}`,
          // 100 views per target ⇒ each post = 200 views,
          // each creator ⇒ 4 posts × 200 = 800 views
          targets: Array.from({ length: TARGETS_PER_POST }, () => ({
            viewCount: 100 + i, // unique per creator so ranks are deterministic
          })),
        });
      }
    }
    mockPrisma.scheduledPost.findMany.mockResolvedValue(posts);

    const start = performance.now();
    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const elapsed = performance.now() - start;

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toHaveLength(CREATORS);
    // Highest index = highest views (100 + i), so creator-499 is rank 1
    expect(body[0].creatorId).toBe(`creator-${CREATORS - 1}`);
    expect(body[0].rank).toBe(1);
    expect(body[0].videoCount).toBe(POSTS_PER_CREATOR);
    expect(body[0].totalViews).toBe(
      POSTS_PER_CREATOR * TARGETS_PER_POST * (100 + CREATORS - 1),
    );
    // Ranks are dense 1..N
    expect(body[CREATORS - 1].rank).toBe(CREATORS);

    // Guard against performance regressions — with mocked DB the aggregation
    // should be near-instant. 500ms is a generous ceiling for CI variance.
    expect(elapsed).toBeLessThan(500);
  });

  it("videos stress: 2000 targets ranked and capped to 25", async () => {
    stubBrandAccess();

    const TARGETS = 2000;
    const targets = Array.from({ length: TARGETS }, (_, i) => ({
      platformPostId: `IG_${i}`,
      publishedAt: new Date("2026-04-10T10:00:00Z"),
      // Randomize-ish view counts so ordering is non-trivial but deterministic
      viewCount: ((i * 7919) % 50_000) + 1,
      connectedAccount: { platform: "INSTAGRAM", username: `u${i}` },
      scheduledPost: {
        id: `post-${i}`,
        userId: `creator-${i % 50}`,
        video: { thumbnailPath: null },
        user: { name: `User ${i % 50}`, image: null },
      },
    }));
    mockPrisma.postTarget.findMany.mockResolvedValue(targets);

    const start = performance.now();
    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const elapsed = performance.now() - start;

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(25);
    // Top entry is max view count in input
    const maxView = Math.max(...targets.map((t) => t.viewCount));
    expect(body[0].views).toBe(maxView);
    // Strictly descending
    for (let i = 1; i < body.length; i++) {
      expect(body[i].views).toBeLessThanOrEqual(body[i - 1].views);
    }
    expect(elapsed).toBeLessThan(500);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Impersonation scope — cross-tenant MONEY leak (the hotfix)
//
// Threat model: leader L runs org A. Member M belongs to brand B (and happens
// to also be in A). L uses read-only "View as M". Because the acting id is M,
// M's BrandMembership makes the isMember check pass for brand B — so WITHOUT the
// session-scope guard, L reads brand B's full roster + per-creator totalPaid
// (money). The guard must validate the SESSION user (L), not the acting id (M).
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · impersonation scope", () => {
  const brandBCampaign = { brandId: "brand-B", userId: "owner-B" };

  function stubImpersonatingLeader(actingMemberId: string) {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-L" } },
      userId: "leader-L",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: actingMemberId,
      impersonating: true,
      error: null,
    });
    // The acting member M IS a member of the target brand (roster membership),
    // so the pre-existing isMember check passes on the ACTING id — only the new
    // session-scope guard can stop the cross-tenant read.
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-M" });
  }

  it("blocks a leader viewing-as a member from another brand's roster (?view=creators): 403 + zero roster/payment reads", async () => {
    stubImpersonatingLeader("member-M");
    mockPrisma.campaign.findUnique.mockResolvedValue(brandBCampaign);
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null); // L does NOT manage brand B

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-B" }),
    });

    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Not authorized for this campaign");
    // The guard validated the SESSION user (leader L), NOT the acting member M.
    // This assertion is the mutation-smoke tripwire: swapping the guard to key
    // on the acting id (`userId: userId`) flips the observed id to member-M.
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { brandId: "brand-B", userId: "leader-L" },
      select: { id: true },
    });
    // The block is BEFORE the program fan-out and every roster/payment read.
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("blocks the same cross-tenant read on the videos view too (?view=videos): 403 + zero post reads", async () => {
    stubImpersonatingLeader("member-M");
    mockPrisma.campaign.findUnique.mockResolvedValue(brandBCampaign);
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null);

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-B" }),
    });

    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Not authorized for this campaign");
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { brandId: "brand-B", userId: "leader-L" },
      select: { id: true },
    });
    // The guard sits before the view branch, so the videos path is covered too.
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("allows a leader viewing-as a member for a campaign the SESSION controls via a brandTeamMember row: 200", async () => {
    stubImpersonatingLeader("member-M");
    // Campaign belongs to brand-A. Leader L manages brand-A only via a team-
    // member row (L !== brand-A id, L !== the owner row) — the row is the sole
    // thing that authorizes the read.
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: "brand-A",
      userId: "owner-A",
    });
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue({ id: "btm-A" });

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-A" }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { brandId: "brand-A", userId: "leader-L" },
      select: { id: true },
    });
    // Guard passed → the roster read proceeds (returns [] from the default mock).
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalled();
  });

  it("does NOT apply the session-scope guard when not impersonating (member happy path unchanged): 200 + no brandTeamMember lookup", async () => {
    // Plain member, no impersonation (default echo mock → impersonating:false).
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "creator-2" } },
      userId: "creator-2",
      error: null,
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    // The guard is gated on acting.impersonating === true — it never runs here.
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });

  it("a non-member with no impersonation is still rejected as not-a-member (403), guard never reached", async () => {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "outsider" } },
      userId: "outsider",
      error: null,
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Not a member/i);
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Money-visibility gating — per-creator totalPaid is PRIVATE to brand
// leadership (OWNER / MANAGER). Ordinary roster members and lower team roles
// (EDITOR / HEAD_EDITOR / VA) get the leaderboard with the money key OMITTED.
//
// Threat model: a brand runs a competition; peers must not see each other's
// pay. Before this gate, ANY BrandMembership member read every peer's
// totalPaid. The fix: serialize totalPaid ONLY for the brand OWNER (the org
// account) or a MANAGER-level team member; everyone else gets the key omitted
// (absent, NOT zeroed — a client must never confuse 0 with hidden). Ranking is
// by totalViews and stays identical regardless of money visibility.
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · money visibility gating", () => {
  // Two-creator roster; b out-views a so b always ranks first. Payment totals:
  // creator-a = 100 + 50 = 150, creator-b = 25. Ranking is by views, so the
  // money values never affect order — proving ordering is unchanged for members.
  function seedRosterAndPayments() {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        joinedAt: new Date("2026-01-01T00:00:00Z"),
        creator: {
          id: "creator-a",
          name: "Alice",
          email: "alice@test.com",
          image: null,
          connectedAccounts: [],
        },
      },
      {
        creatorId: "creator-b",
        joinedAt: new Date("2026-01-02T00:00:00Z"),
        creator: {
          id: "creator-b",
          name: "Bob",
          email: "bob@test.com",
          image: null,
          connectedAccounts: [],
        },
      },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      { userId: "creator-a", targets: [{ viewCount: 100 }] },
      { userId: "creator-b", targets: [{ viewCount: 500 }] },
    ]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { creatorId: "creator-a", amount: 100 },
      { creatorId: "creator-a", amount: 50 },
      { creatorId: "creator-b", amount: 25 },
    ]);
  }

  it("ordinary member: 200, rows present, NO totalPaid on any row (own row included), payment read skipped", async () => {
    // Acting user is roster member creator-a viewing their own program.
    mockRequireSession.mockResolvedValue({
      ...authedSession,
      userId: "creator-a",
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-a" });
    // Not a team member → default findUnique null → cannot see money.
    seedRosterAndPayments();

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(2);

    // NO money key on ANY row — including the requester's OWN row (creator-a).
    for (const row of body) {
      expect(row).not.toHaveProperty("totalPaid");
    }
    const ownRow = body.find(
      (r: { creatorId: string }) => r.creatorId === "creator-a",
    );
    expect(ownRow).toBeDefined();
    expect(ownRow).not.toHaveProperty("totalPaid");

    // Ordering unchanged for members: ranked by totalViews desc (b:500, a:100).
    expect(body.map((r: { creatorId: string }) => r.creatorId)).toEqual([
      "creator-b",
      "creator-a",
    ]);
    expect(body[0]).toMatchObject({ rank: 1, creatorId: "creator-b", totalViews: 500 });
    expect(body[1]).toMatchObject({ rank: 2, creatorId: "creator-a", totalViews: 100 });

    // The payment table is never even queried for a non-leadership requester.
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    // The money-role lookup WAS consulted (member is not the org account).
    expect(mockPrisma.brandTeamMember.findUnique).toHaveBeenCalledWith({
      where: { brandId_userId: { brandId: "brand-1", userId: "creator-a" } },
      select: { role: true },
    });
  });

  it("brand OWNER (org account): full money fields with exact values, no role lookup needed", async () => {
    stubBrandAccess(); // userId === brandId === "brand-1"
    seedRosterAndPayments();

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();

    const a = body.find((r: { creatorId: string }) => r.creatorId === "creator-a");
    const b = body.find((r: { creatorId: string }) => r.creatorId === "creator-b");
    expect(a.totalPaid).toBe(150);
    expect(b.totalPaid).toBe(25);

    // Org account short-circuits the role lookup (isBrand ⇒ canSeeMoney).
    expect(mockPrisma.brandTeamMember.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).toHaveBeenCalled();
  });

  it("MANAGER team member (also on the roster so the access gate passes): full money, exact values", async () => {
    // A distinct user who is BOTH a roster member (passes isMember) AND holds a
    // MANAGER team seat (grants money visibility).
    mockRequireSession.mockResolvedValue({
      ...authedSession,
      userId: "manager-1",
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-mgr" });
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "MANAGER" });
    seedRosterAndPayments();

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    const a = body.find((r: { creatorId: string }) => r.creatorId === "creator-a");
    const b = body.find((r: { creatorId: string }) => r.creatorId === "creator-b");
    expect(a.totalPaid).toBe(150);
    expect(b.totalPaid).toBe(25);
    expect(mockPrisma.payment.findMany).toHaveBeenCalled();
  });

  it("lower team role (VA) on the roster: money OMITTED — VAs manage posting, not money", async () => {
    mockRequireSession.mockResolvedValue({
      ...authedSession,
      userId: "va-1",
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-va" });
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "VA" });
    seedRosterAndPayments();

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    for (const row of body) {
      expect(row).not.toHaveProperty("totalPaid");
    }
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });

  it("EDITOR team role on the roster: money OMITTED (only OWNER/MANAGER qualify)", async () => {
    mockRequireSession.mockResolvedValue({
      ...authedSession,
      userId: "editor-1",
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-ed" });
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "EDITOR" });
    seedRosterAndPayments();

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    for (const row of body) {
      expect(row).not.toHaveProperty("totalPaid");
    }
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });

  it("leader viewing-as a member (impersonation) reads the member's-eye view: money OMITTED", async () => {
    // Session = leader-L who legitimately controls brand-1 (team row present, so
    // the #848 impersonation guard passes), acting-as roster member creator-a.
    // The money gate keys on the ACTING id (creator-a, an ordinary member) → no
    // money. This proves view-as never leaks pay even for a real leader.
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-L" } },
      userId: "leader-L",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-a",
      impersonating: true,
      error: null,
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-a" });
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue({ id: "btm-L" }); // guard passes
    seedRosterAndPayments();

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    for (const row of body) {
      expect(row).not.toHaveProperty("totalPaid");
    }
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    // The impersonation guard (#848) still validated the SESSION user (leader-L).
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { brandId: "brand-1", userId: "leader-L" },
      select: { id: true },
    });
  });
});
