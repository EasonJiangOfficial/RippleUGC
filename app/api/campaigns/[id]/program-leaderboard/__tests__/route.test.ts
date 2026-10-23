/**
 * Integration + stress tests for GET /api/campaigns/[id]/program-leaderboard.
 *
 * Validates:
 *  - Auth: 401 unauthenticated, 403 non-member, 200 for owner/brand/member
 *  - Input validation: invalid ?view param -> 400
 *  - Edge cases: campaign not found, not-a-brand campaign, empty program
 *  - Creators view: aggregation across every Campaign row for the brand,
 *    ranking by PlatformPost.viewCount desc, distinct-handle dedup
 *  - Videos view: top-25 cap, ordering by PlatformPost.viewCount desc, platform URL builder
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
  platformPost: {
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
  mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([
    { id: "camp-brand" },
    { id: "camp-creator-1" },
    { id: "camp-creator-2" },
  ]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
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
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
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
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { viewCount: 1000, connectedAccount: { userId: "creator-a" } },
      { viewCount: 500, connectedAccount: { userId: "creator-a" } },
      { viewCount: 2000, connectedAccount: { userId: "creator-a" } },
      { viewCount: 100, connectedAccount: { userId: "creator-b" } },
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
      videoCount: 3,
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

  // ── Email masking (owner decision: "mask it") ──────────────────────────
  // Cross-user-visible: every roster member sees every other member's row,
  // so a raw email must never appear ANYWHERE in the response payload.
  describe("creator name masking (no raw email ever)", () => {
    it("shows the display name as-is when the creator has one, and the response contains no email", async () => {
      mockPrisma.brandMembership.findMany.mockResolvedValue([
        {
          creatorId: "creator-a",
          joinedAt: new Date("2026-01-01T00:00:00Z"),
          creator: {
            id: "creator-a",
            name: "Alice",
            email: "sentinel-leak-check@example.com",
            image: null,
            connectedAccounts: [],
          },
        },
      ]);

      const res = await GET(makeRequest("creators"), {
        params: Promise.resolve({ id: "camp-1" }),
      });
      const body = await res.json();

      expect(body[0].name).toBe("Alice");
      const raw = JSON.stringify(body);
      expect(raw).not.toContain("sentinel-leak-check@example.com");
      expect(raw).not.toContain("@example.com");
    });

    it("masks the local part when the creator has no name, and never leaks the raw email anywhere in the payload", async () => {
      mockPrisma.brandMembership.findMany.mockResolvedValue([
        {
          creatorId: "creator-a",
          joinedAt: new Date("2026-01-01T00:00:00Z"),
          creator: {
            id: "creator-a",
            name: null,
            email: "sentinel-leak-check@example.com",
            image: null,
            connectedAccounts: [],
          },
        },
      ]);

      const res = await GET(makeRequest("creators"), {
        params: Promise.resolve({ id: "camp-1" }),
      });
      const body = await res.json();

      // Masked local part: first 3 chars + ellipsis, no domain, no raw email.
      expect(body[0].name).toBe("sen…");
      expect(body[0].name).not.toBe("Unknown Creator");

      const raw = JSON.stringify(body);
      expect(raw).not.toContain("sentinel-leak-check@example.com");
      expect(raw).not.toContain("sentinel-leak-check");
    });

    it("never emits the domain part of the email, even for short local parts", async () => {
      mockPrisma.brandMembership.findMany.mockResolvedValue([
        {
          creatorId: "creator-a",
          joinedAt: new Date("2026-01-01T00:00:00Z"),
          creator: {
            id: "creator-a",
            name: null,
            email: "jo@sentinel-domain-check.example",
            image: null,
            connectedAccounts: [],
          },
        },
      ]);

      const res = await GET(makeRequest("creators"), {
        params: Promise.resolve({ id: "camp-1" }),
      });
      const body = await res.json();

      expect(body[0].name).toBe("jo…");
      const raw = JSON.stringify(body);
      expect(raw).not.toContain("sentinel-domain-check");
      expect(raw).not.toContain("@");
    });

    it("keeps ordering/ties unchanged when some rows fall back to a masked name", async () => {
      mockPrisma.brandMembership.findMany.mockResolvedValue([
        {
          creatorId: "creator-a",
          joinedAt: new Date("2026-01-02T00:00:00Z"),
          creator: {
            id: "creator-a",
            name: null,
            email: "aaron-sentinel@example.com",
            image: null,
            connectedAccounts: [],
          },
        },
        {
          creatorId: "creator-b",
          joinedAt: new Date("2026-01-01T00:00:00Z"),
          creator: {
            id: "creator-b",
            name: "Bob",
            email: "bob-sentinel@example.com",
            image: null,
            connectedAccounts: [],
          },
        },
      ]);
      // Tie on totalViews AND videoCount -> break on joinedAt (older first),
      // same rule as before masking existed.
      mockPrisma.platformPost.findMany.mockResolvedValue([
        { viewCount: 100, connectedAccount: { userId: "creator-a" } },
        { viewCount: 100, connectedAccount: { userId: "creator-b" } },
      ]);

      const res = await GET(makeRequest("creators"), {
        params: Promise.resolve({ id: "camp-1" }),
      });
      const body = await res.json();

      expect(body).toHaveLength(2);
      // Bob joined earlier -> ranks first despite alphabetical order of the
      // masked name vs "Bob".
      expect(body[0].creatorId).toBe("creator-b");
      expect(body[0].name).toBe("Bob");
      expect(body[1].creatorId).toBe("creator-a");
      expect(body[1].name).toBe("aar…");

      const raw = JSON.stringify(body);
      expect(raw).not.toContain("aaron-sentinel@example.com");
      expect(raw).not.toContain("bob-sentinel@example.com");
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { viewCount: null, connectedAccount: { userId: "creator-a" } },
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
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(call.where.connectedAccount.campaignId.in).toEqual([
      "camp-brand",
      "camp-creator-1",
      "camp-creator-2",
    ]);
    expect(call.where.connectedAccount.disconnectedAt).toBeNull();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
  });

  it("returns PlatformPost.viewCount of 16_000_000 even when PostTarget.viewCount is 0/null", async () => {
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 16_000_000,
        connectedAccount: { userId: "creator-a" },
      },
    ]);
    // Vestigial store still answers 0/null if anyone asked it — the route must not.
    mockPrisma.postTarget.findMany.mockResolvedValue([
      { viewCount: 0 },
      { viewCount: null },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      { userId: "creator-a", targets: [{ viewCount: null }] },
    ]);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body[0].totalViews).toBe(16_000_000);
    expect(body[0].videoCount).toBe(1);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("counts a cross-provider duplicate PlatformPost once (views and videoCount)", async () => {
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { viewCount: 5000, platform: "INSTAGRAM", platformPostId: "IG_DUP", connectedAccount: { userId: "creator-a" } },
      { viewCount: 5000, platform: "INSTAGRAM", platformPostId: "IG_DUP", connectedAccount: { userId: "creator-a" } },
      { viewCount: 100, platform: "TIKTOK", platformPostId: "TT_1", connectedAccount: { userId: "creator-a" } },
    ]);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(body[0].totalViews).toBe(5100);
    expect(body[0].videoCount).toBe(2);
  });

  it("counts a UnifiedVideo group once in videoCount but sums every platform's views (stats-card parity)", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        joinedAt: new Date("2026-01-01T00:00:00Z"),
        creator: { id: "creator-a", name: "Alice", email: "a@test.com", image: null, connectedAccounts: [] },
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // One video cross-posted to IG + TikTok (one UnifiedVideo group)…
      { viewCount: 1000, platform: "INSTAGRAM", platformPostId: "IG_1", connectedAccount: { userId: "creator-a" }, unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      { viewCount: 300, platform: "TIKTOK", platformPostId: "TT_1", connectedAccount: { userId: "creator-a" }, unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      // …plus one unlinked post.
      { viewCount: 50, platform: "TIKTOK", platformPostId: "TT_2", connectedAccount: { userId: "creator-a" }, unifiedVideoLink: null },
    ]);

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(body[0].videoCount).toBe(2);
    expect(body[0].totalViews).toBe(1350);
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(call.select.unifiedVideoLink).toEqual({ select: { unifiedVideoId: true } });
  });

  it("leaves PARTNER handles out of the posts read AND the handle chips (stats-card parity)", async () => {
    await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const posts = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(posts.where.connectedAccount.provider).toEqual({ not: "PARTNER" });
    const roster = mockPrisma.brandMembership.findMany.mock.calls[0][0];
    expect(roster.select.creator.select.connectedAccounts.where.provider).toEqual({ not: "PARTNER" });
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "post-1",
        platformPostId: "IG_ABC",
        postedAt: new Date("2026-04-10T10:00:00Z"),
        viewCount: 5000,
        caption: null,
        mediaUrl: null,
        permalinkUrl: null,
        platform: "INSTAGRAM",
        connectedAccount: {
          username: "alice_ig",
          userId: "creator-a",
          user: { name: "Alice", image: null },
        },
      },
      {
        id: "post-2",
        platformPostId: "TT_XYZ",
        postedAt: new Date("2026-04-11T10:00:00Z"),
        viewCount: 9000,
        caption: null,
        mediaUrl: null,
        permalinkUrl: null,
        platform: "TIKTOK",
        connectedAccount: {
          username: "bob_tt",
          userId: "creator-b",
          user: { name: "Bob", image: null },
        },
      },
      {
        id: "post-3",
        platformPostId: "",
        postedAt: null,
        viewCount: 20,
        caption: null,
        mediaUrl: null,
        permalinkUrl: null,
        platform: "INSTAGRAM",
        connectedAccount: {
          username: "carl_ig",
          userId: "creator-c",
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
    const posts = Array.from({ length: 50 }, (_, i) => ({
      id: `post-${i}`,
      platformPostId: `IG_${i}`,
      postedAt: new Date("2026-04-10T10:00:00Z"),
      viewCount: 10_000 - i, // strictly decreasing so order is stable
      caption: null,
      mediaUrl: null,
      permalinkUrl: null,
      platform: "INSTAGRAM",
      connectedAccount: {
        username: `u${i}`,
        userId: `creator-${i}`,
        user: { name: `User ${i}`, image: null },
      },
    }));
    mockPrisma.platformPost.findMany.mockResolvedValue(posts);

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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "p1",
        platformPostId: "IG_1",
        postedAt: null,
        viewCount: null,
        caption: null,
        mediaUrl: null,
        permalinkUrl: null,
        platform: "INSTAGRAM",
        connectedAccount: {
          username: "u",
          userId: "c1",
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

  it("filters to PlatformPost rows on program campaigns only", async () => {
    await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(call.where.connectedAccount.campaignId.in).toEqual([
      "camp-brand",
      "camp-creator-1",
      "camp-creator-2",
    ]);
    expect(call.where.connectedAccount.disconnectedAt).toBeNull();
    expect(call.where.connectedAccount.provider).toEqual({ not: "PARTNER" });
    // `id` tiebreak: equal-view rows must rank the same on every load.
    expect(call.orderBy).toEqual([{ viewCount: "desc" }, { id: "asc" }]);
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("returns PlatformPost.viewCount of 16_000_000 even when PostTarget.viewCount is 0", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-16m",
        platformPostId: "IG_HIT",
        postedAt: new Date("2026-04-10T10:00:00Z"),
        viewCount: 16_000_000,
        caption: null,
        mediaUrl: null,
        permalinkUrl: null,
        platform: "INSTAGRAM",
        connectedAccount: {
          username: "alice_ig",
          userId: "creator-a",
          user: { name: "Alice", image: null },
        },
      },
    ]);
    mockPrisma.postTarget.findMany.mockResolvedValue([
      { viewCount: 0, platformPostId: "IG_HIT" },
    ]);

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body[0].views).toBe(16_000_000);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
  });

  it("collapses the same media synced under two providers into ONE row (highest reading wins)", async () => {
    const row = (id: string, viewCount: number) => ({
      id,
      platformPostId: "TT_DUP",
      postedAt: new Date("2026-04-10T10:00:00Z"),
      viewCount,
      caption: null,
      mediaUrl: null,
      permalinkUrl: null,
      platform: "TIKTOK",
      connectedAccount: {
        username: "alice_tt",
        userId: "creator-a",
        user: { name: "Alice", image: null },
      },
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      row("pp-pfm", 7000),
      row("pp-outstand", 0),
    ]);

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();

    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ postId: "pp-pfm", views: 7000 });
  });

  it("routes an expiring PlatformPost mediaUrl through the self-heal thumbnail proxy", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-thumb",
        platformPostId: "IG_T",
        postedAt: null,
        viewCount: 10,
        caption: null,
        mediaUrl: "https://scontent.cdninstagram.com/v/t51/expiring.jpg?oe=1",
        permalinkUrl: null,
        platform: "INSTAGRAM",
        connectedAccount: {
          username: "u",
          userId: "c1",
          user: { name: "A", image: null },
        },
      },
    ]);
    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();
    expect(body[0].thumbnail).toBe("/api/thumbnail?id=pp-thumb&type=PLATFORM_POST");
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { viewCount: 100, connectedAccount: { userId: "creator-a" } },
      { viewCount: 50, connectedAccount: { userId: "creator-b" } },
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
        // Two PlatformPost rows per scheduled-post analogue (old: 2 targets
        // at 100+i views each) so totals stay 4 × 2 × (100+i).
        for (let t = 0; t < TARGETS_PER_POST; t++) {
          posts.push({
            viewCount: 100 + i, // unique per creator so ranks are deterministic
            connectedAccount: { userId: `creator-${i}` },
          });
        }
      }
    }
    mockPrisma.platformPost.findMany.mockResolvedValue(posts);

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
    expect(body[0].videoCount).toBe(POSTS_PER_CREATOR * TARGETS_PER_POST);
    expect(body[0].totalViews).toBe(
      POSTS_PER_CREATOR * TARGETS_PER_POST * (100 + CREATORS - 1),
    );
    // Ranks are dense 1..N
    expect(body[CREATORS - 1].rank).toBe(CREATORS);

    // Guard against performance regressions — with mocked DB the aggregation
    // should be near-instant. 500ms is a generous ceiling for CI variance.
    expect(elapsed).toBeLessThan(500);
  });

  it("videos stress: 2000 PlatformPosts ranked and capped to 25", async () => {
    stubBrandAccess();

    const TARGETS = 2000;
    const posts = Array.from({ length: TARGETS }, (_, i) => ({
      id: `post-${i}`,
      platformPostId: `IG_${i}`,
      postedAt: new Date("2026-04-10T10:00:00Z"),
      // Randomize-ish view counts so ordering is non-trivial but deterministic
      viewCount: ((i * 7919) % 50_000) + 1,
      caption: null,
      mediaUrl: null,
      permalinkUrl: null,
      platform: "INSTAGRAM",
      connectedAccount: {
        username: `u${i}`,
        userId: `creator-${i % 50}`,
        user: { name: `User ${i % 50}`, image: null },
      },
    }));
    mockPrisma.platformPost.findMany.mockResolvedValue(posts);

    const start = performance.now();
    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const elapsed = performance.now() - start;

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(25);
    // Top entry is max view count in input
    const maxView = Math.max(...posts.map((t) => t.viewCount));
    expect(body[0].views).toBe(maxView);
    // Strictly descending
    for (let i = 1; i < body.length; i++) {
      expect(body[i].views).toBeLessThanOrEqual(body[i - 1].views);
    }
    expect(elapsed).toBeLessThan(500);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Impersonation scope — cross-tenant MONEY leak (canonical session-scope guard)
//
// Threat model: leader L runs org A (the org the "View as" session is BOUND to,
// `scopeOrgId`). Member M belongs to brand B (and happens to also be in A). L
// uses read-only "View as M". Because the acting id is M, M's BrandMembership
// makes the isMember check pass for brand B — so WITHOUT the tenant guard L reads
// brand B's full roster + per-creator totalPaid (money). The CANONICAL guard
// (lib/community/session-scope.ts) admits a campaign iff its owning org ===
// scopeOrgId (org A) — NOT every brand the impersonator manages (the prior inline
// copy enumerated brandTeamMember for the session user, which WIDENED scope).
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · impersonation scope", () => {
  function stubImpersonatingLeader(scopeOrgId: string) {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-L" } },
      userId: "leader-L",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "member-M",
      sessionUserId: "leader-L",
      scopeOrgId,
      impersonating: true,
      error: null,
    });
    // The acting member M IS a member of the target brand (roster membership),
    // so the pre-existing isMember check passes on the ACTING id — only the
    // tenant guard can stop the cross-tenant read.
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-M" });
  }

  it("blocks a leader BOUND to org A viewing-as M for a brand-B campaign EVEN IF L also manages B (?view=creators): 404 + zero roster reads", async () => {
    stubImpersonatingLeader("brand-A");
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: "brand-B",
      userId: "owner-B",
      masterCampaignId: null,
    });
    // WIDENING TRIPWIRE: L genuinely manages brand-B (a team-member row exists).
    // The canonical guard keys on the BOUND org (A), so this must NOT unlock B.
    // Restoring the old brandTeamMember enumeration flips this to 200 (RED).
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue({ id: "btm-B" });

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-B" }),
    });

    // 404 (not 403) so a foreign campaign is indistinguishable from a missing one
    // — the impersonation guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("UGC Deal not found or not a brand UGC deal");
    // Canonical brand-tenant compare short-circuits before ANY prisma call — the
    // widening brandTeamMember enumeration is gone.
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
    // The block is BEFORE the program fan-out and every roster/payment read.
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("blocks the same cross-tenant read on the videos view too (?view=videos): 404 + zero post reads", async () => {
    stubImpersonatingLeader("brand-A");
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: "brand-B",
      userId: "owner-B",
      masterCampaignId: null,
    });

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-B" }),
    });

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("UGC Deal not found or not a brand UGC deal");
    // The guard sits before the view branch, so the videos path is covered too.
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("allows a leader viewing-as M for the campaign whose brand IS the bound org (scopeOrgId): 200", async () => {
    stubImpersonatingLeader("brand-A");
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: "brand-A",
      userId: "owner-A",
      masterCampaignId: null,
    });

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-A" }),
    });

    expect(res.status).toBe(200);
    // Guard passed via brand tenant → the roster read proceeds.
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalled();
  });

  it("404s a FOREIGN existing brand program where the impersonated member is NOT a member — the membership query never fires (F6 oracle: indistinguishable from a nonexistent id)", async () => {
    // Leader bound to org A views-as M for a brand-B program, and M is NOT a
    // member here (brandMembership.findUnique → null). The tenant guard runs
    // BEFORE the membership check, so this is 404 (== a nonexistent / non-brand
    // id), NOT the 403 a non-member would otherwise get — closing the oracle.
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-L" } },
      userId: "leader-L",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "member-M",
      sessionUserId: "leader-L",
      scopeOrgId: "brand-A",
      impersonating: true,
      error: null,
    });
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: "brand-B",
      userId: "owner-B",
      masterCampaignId: null,
    });
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null); // NOT a member

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-B" }),
    });

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("UGC Deal not found or not a brand UGC deal");
    // The membership query never ran — the guard short-circuits it, so a
    // non-member foreign program is indistinguishable from a missing id.
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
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
// Reassignment escape (codex FINAL F1) — a creator's / PlatformPost's
// connectedAccount that has been reassigned to ANOTHER brand's campaign must
// NOT surface on THIS program's leaderboard. Both views constrain the
// connectedAccount relation to `programCampaignIds`; the mocks below HONOR
// that predicate, so removing it makes the foreign handle reappear (RED —
// the mutation-smoke target).
// ───────────────────────────────────────────────────────────────────────────
describe("program-leaderboard · reassignment escape (F1)", () => {
  // programCampaignIds resolves to these three (the beforeEach default).
  const PROGRAM_IDS = ["camp-brand", "camp-creator-1", "camp-creator-2"];
  const FOREIGN_CAMPAIGN = "camp-brand-B"; // a DIFFERENT brand's campaign

  beforeEach(() => {
    stubBrandAccess();
  });

  // ── creators view ────────────────────────────────────────────────────────
  it("creators: asks Prisma to constrain creator.connectedAccounts to programCampaignIds", async () => {
    await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const call = mockPrisma.brandMembership.findMany.mock.calls[0][0];
    const caNode = call.select.creator.select.connectedAccounts;
    expect(caNode.where.campaignId.in).toEqual(PROGRAM_IDS);
  });

  it("creators: a foreign-program account (@private_b) is NEVER serialized as a handle", async () => {
    // The mock HONORS the connectedAccounts where — exactly Prisma's behavior.
    mockPrisma.brandMembership.findMany.mockImplementation((args: {
      select: { creator: { select: { connectedAccounts: { where?: { campaignId?: { in?: string[] } } } } } };
    }) => {
      const allowed =
        args.select.creator.select.connectedAccounts.where?.campaignId?.in;
      // Each fixture account carries an INTERNAL campaignId used only to apply
      // the where; the route selects { platform, username }, so project to that.
      const rawAccounts = [
        { platform: "INSTAGRAM", username: "alice_ig", campaignId: "camp-creator-2" },
        { platform: "INSTAGRAM", username: "private_b", campaignId: FOREIGN_CAMPAIGN },
      ];
      const kept = allowed
        ? rawAccounts.filter((a) => allowed.includes(a.campaignId))
        : rawAccounts; // predicate absent (regression) → leaks everything
      return Promise.resolve([
        {
          creatorId: "creator-a",
          joinedAt: new Date("2026-01-01T00:00:00Z"),
          creator: {
            id: "creator-a",
            name: "Alice",
            email: "alice@test.com",
            image: null,
            connectedAccounts: kept.map(({ platform, username }) => ({ platform, username })),
          },
        },
      ]);
    });

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();
    const serialized = JSON.stringify(body);

    expect(res.status).toBe(200);
    // The in-program handle stays; the reassigned org-B handle is gone.
    expect(serialized).toContain("alice_ig");
    expect(serialized).not.toContain("private_b");
    expect(body[0].handles).toEqual([
      { platform: "INSTAGRAM", username: "alice_ig" },
    ]);
    expect(body[0].accountCount).toBe(1);
  });

  // ── creators view: the AGGREGATE-NUMBER leak (directive B / finding 1) ─────
  it("creators: asks Prisma to constrain PlatformPost accounts to programCampaignIds", async () => {
    await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    // Same connectedAccount predicate the videos view uses — removing it is
    // the finding-1 regression.
    expect(call.where.connectedAccount.campaignId.in).toEqual(PROGRAM_IDS);
    expect(call.where.connectedAccount.disconnectedAt).toBeNull();
  });

  it("creators: a reassigned foreign PlatformPost's 9000 views do NOT enter totalViews or the rank (mutation-smoke target)", async () => {
    // creator-a has TWO PlatformPosts: an in-program one (100 views) and one
    // whose account was REASSIGNED to org B (9000 views). Even though the
    // foreign HANDLE is already hidden, the foreign VIEWS must not inflate
    // totalViews (9100) or the rank. The mock HONORS the aggregation's
    // connectedAccount predicate exactly as Postgres would.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        joinedAt: new Date("2026-01-01T00:00:00Z"),
        creator: { id: "creator-a", name: "Alice", email: "a@t.com", image: null, connectedAccounts: [] },
      },
      {
        creatorId: "creator-b",
        joinedAt: new Date("2026-01-02T00:00:00Z"),
        creator: { id: "creator-b", name: "Bob", email: "b@t.com", image: null, connectedAccounts: [] },
      },
    ]);
    mockPrisma.platformPost.findMany.mockImplementation((args: {
      where: { connectedAccount?: { campaignId?: { in?: string[] } } };
    }) => {
      const allowed = args.where.connectedAccount?.campaignId?.in;
      const rawPosts = [
        {
          viewCount: 100,
          userId: "creator-a",
          _acctCampaignId: "camp-creator-1", // in program
        },
        {
          viewCount: 9000,
          userId: "creator-a",
          _acctCampaignId: FOREIGN_CAMPAIGN, // reassigned to org B
        },
        {
          viewCount: 200,
          userId: "creator-b",
          _acctCampaignId: "camp-creator-2",
        },
      ];
      // predicate absent (regression) → foreign post survives → totalViews 9100 → RED.
      const kept = allowed
        ? rawPosts.filter((p) => allowed.includes(p._acctCampaignId))
        : rawPosts;
      return Promise.resolve(
        kept.map((p) => ({
          viewCount: p.viewCount,
          connectedAccount: { userId: p.userId },
        })),
      );
    });

    const res = await GET(makeRequest("creators"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);

    const alice = body.find((c: { creatorId: string }) => c.creatorId === "creator-a");
    const bob = body.find((c: { creatorId: string }) => c.creatorId === "creator-b");
    // The foreign 9000-view target is excluded → 100, never 9100.
    expect(alice.totalViews).toBe(100);
    expect(bob.totalViews).toBe(200);
    // Rank reflects the SANITIZED totals: Bob (200) outranks Alice (100). A leak
    // would make Alice 9100 → rank 1 (the exact leak signature this guards).
    expect(bob.rank).toBe(1);
    expect(alice.rank).toBe(2);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("9000");
    expect(serialized).not.toContain("9100");
  });

  // ── videos view ──────────────────────────────────────────────────────────
  it("videos: asks Prisma to constrain the post's connectedAccount to programCampaignIds", async () => {
    await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(call.where.connectedAccount.campaignId.in).toEqual(PROGRAM_IDS);
    expect(call.where.connectedAccount.disconnectedAt).toBeNull();
  });

  it("videos: a target whose account was reassigned to org B (@reassigned_b) is NEVER serialized", async () => {
    mockPrisma.platformPost.findMany.mockImplementation((args: {
      where: { connectedAccount?: { campaignId?: { in?: string[] } } };
    }) => {
      const allowed = args.where.connectedAccount?.campaignId?.in;
      const rawPosts = [
        {
          id: "post-good",
          platformPostId: "IG_GOOD",
          postedAt: new Date("2026-04-10T10:00:00Z"),
          viewCount: 5000,
          caption: null,
          mediaUrl: null,
          permalinkUrl: null,
          platform: "INSTAGRAM",
          _acctCampaignId: "camp-creator-1",
          connectedAccount: {
            username: "alice_ig",
            userId: "creator-a",
            user: { name: "Alice", image: null },
          },
        },
        {
          id: "post-foreign",
          platformPostId: "IG_FOREIGN",
          postedAt: new Date("2026-04-11T10:00:00Z"),
          viewCount: 9000, // higher — would rank #1 if it leaked
          caption: null,
          mediaUrl: null,
          permalinkUrl: null,
          platform: "INSTAGRAM",
          _acctCampaignId: FOREIGN_CAMPAIGN,
          connectedAccount: {
            username: "reassigned_b",
            userId: "creator-b",
            user: { name: "Bob", image: null },
          },
        },
      ];
      const kept = allowed
        ? rawPosts.filter((t) => allowed.includes(t._acctCampaignId))
        : rawPosts; // predicate absent (regression) → leaks the reassigned post
      // Strip the internal marker (Prisma would only return selected columns).
      return Promise.resolve(
        kept.map(({ _acctCampaignId, ...rest }) => rest),
      );
    });

    const res = await GET(makeRequest("videos"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    const body = await res.json();
    const serialized = JSON.stringify(body);

    expect(res.status).toBe(200);
    expect(body).toHaveLength(1);
    expect(body[0].username).toBe("alice_ig");
    // The reassigned org-B handle + its post id never reach the client.
    expect(serialized).not.toContain("reassigned_b");
    expect(serialized).not.toContain("IG_FOREIGN");
    expect(serialized).not.toContain("post-foreign");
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { viewCount: 100, connectedAccount: { userId: "creator-a" } },
      { viewCount: 500, connectedAccount: { userId: "creator-b" } },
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
    // Session = leader-L bound to org "brand-1" (the campaign's brand → the
    // canonical session-scope guard passes via brand-tenant compare), acting-as
    // roster member creator-a. The money gate keys on the ACTING id (creator-a,
    // an ordinary member) → no money. This proves view-as never leaks pay even
    // for a real leader. (Adapted from #848's inline-guard variant to the merged
    // branch scope guard: scopeOrgId === leaderId === the bound brand.)
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "leader-L" } },
      userId: "leader-L",
      error: null,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-a",
      sessionUserId: "leader-L",
      scopeOrgId: "brand-1",
      leaderId: "brand-1",
      impersonating: true,
      error: null,
    });
    mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-a" });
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
    // The money-role lookup keyed on the ACTING member (creator-a), never the
    // impersonating session user — so a leader "view as" reads the member's-eye
    // view without money.
    expect(mockPrisma.brandTeamMember.findUnique).toHaveBeenCalledWith({
      where: { brandId_userId: { brandId: "brand-1", userId: "creator-a" } },
      select: { role: true },
    });
  });
});
