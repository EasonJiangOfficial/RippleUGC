/**
 * Integration tests for GET /api/brand/dashboard.
 *
 * The brand analytics dashboard reuses the SAME org-agnostic aggregation core
 * (`lib/dashboard/org-dashboard.ts`) the community-leader dashboard uses, but
 * guards with the BRAND session (`requireBrandSession`) and rejects COMMUNITY
 * orgs (they have their own dashboard). These tests assert:
 *   - 401/403 propagates when the caller is not an authenticated brand.
 *   - A COMMUNITY org is rejected with 403 (wrong dashboard).
 *   - Aggregation is scoped to THIS brand's creators — every member query is
 *     keyed to `brandId === brand.brandId`, never another brand's id.
 *   - The payload is the rich shape (hero/trends/creators/campaigns/content) and
 *     INCLUDES money — a brand pays its creators, so spend/earnings is surfaced.
 *   - Empty brand → 200 with a zeroed shape (no post aggregation).
 *
 * Only prisma + the brand guard + the image resolver are mocked; the real
 * aggregation helpers run through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock the brand session guard ────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

// ── Mock Prisma (the real aggregate helpers read through this) ───────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn(), findFirst: vi.fn() },
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  postTarget: { findMany: vi.fn() },
  // @handle decoration for the TOP leaderboard rows (attachLeaderboardAccounts).
  connectedAccount: { findMany: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Image resolver: identity passthrough ────────────────────────────────────
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/brand/dashboard/route";

function req(window?: string): NextRequest {
  const qs = window ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/brand/dashboard${qs}`);
}

const brandOk = {
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  error: null,
};

function stubBrand() {
  mockRequireBrandSession.mockResolvedValue(brandOk);
  // Default: a genuine BRAND org (not a community).
  mockPrisma.user.findUnique.mockResolvedValue({
    orgType: "BRAND",
    brandName: "Acme Co",
    name: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Safe empty defaults; individual tests override.
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.user.findUnique.mockResolvedValue({
    orgType: "BRAND",
    brandName: "Acme Co",
    name: null,
  });
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findFirst.mockResolvedValue(null);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/dashboard · auth", () => {
  it("propagates the guard's 401/403 when caller is not an authenticated brand", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });

    const res = await GET(req());
    expect(res).toBe(unauthorized);
    expect(res.status).toBe(401);
    // Guard short-circuits before any DB read.
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 (wrong dashboard)", async () => {
    mockRequireBrandSession.mockResolvedValue(brandOk);
    mockPrisma.user.findUnique.mockResolvedValue({
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
      name: null,
    });

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/community/i);
    // A community is rejected before any member aggregation runs.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/dashboard · empty brand", () => {
  it("returns a zeroed shape (200) when the brand has no creators", async () => {
    stubBrand();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.communityName).toBe("Acme Co");
    expect(body.totalMembers).toBe(0);
    expect(body.totalVideos).toBe(0);
    expect(body.totalViews).toBe(0);
    expect(body.members).toEqual([]);
    expect(body.leaderboard).toEqual([]);
    // Hero + bundles still present (zeroed) so the client renders empty states.
    expect(body.hero).toBeDefined();
    expect(body.hero.totalEarnings).toBe(0);
    expect(body.trends).toBeDefined();
    expect(body.creators).toBeDefined();
    expect(body.campaigns).toBeDefined();
    expect(body.content).toBeDefined();
    // Never aggregate posts for an empty brand.
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("falls back to the user `name` when `brandName` is unset", async () => {
    mockRequireBrandSession.mockResolvedValue(brandOk);
    mockPrisma.user.findUnique.mockResolvedValue({
      orgType: "BRAND",
      brandName: null,
      name: "Jane's Studio",
    });
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();
    expect(body.communityName).toBe("Jane's Studio");
  });
});

describe("GET /api/brand/dashboard · brand-scoped aggregation + money", () => {
  beforeEach(() => {
    stubBrand();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a", joinedAt: new Date() },
      { creatorId: "creator-b", joinedAt: new Date() },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
      { id: "creator-b", name: "Bob", image: null },
    ]);
  });

  it("scopes every member query to THIS brand's id (brandId === brand.brandId)", async () => {
    await GET(req());

    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalled();
    for (const call of mockPrisma.brandMembership.findMany.mock.calls) {
      // Every membership lookup (member ids, hero deltas, new-members trend) is
      // scoped to THIS brand — never a different brand's creators.
      expect(call[0].where.brandId).toBe("brand-1");
    }
  });

  it("groups views/videos by creator userId and INCLUDES per-creator earnings", async () => {
    // creator-a: 2 standalone videos (1000 + 2500 = 3500 views). creator-b: 1.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-a1",
        viewCount: 1000,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        id: "pp-a2",
        viewCount: 2500,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        id: "pp-b1",
        viewCount: 100,
        connectedAccountId: "acc-b",
        connectedAccount: { userId: "creator-b" },
        unifiedVideoLink: null,
      },
    ]);
    // creator-a's paying campaign pays $150/video on acc-a → 2 videos = $300.
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Spring Launch",
        brandId: "brand-1",
        brand: { brandName: "Acme Co", name: null },
        paymentPerVideo: 150,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-a" }],
      },
      {
        userId: "creator-b",
        name: "Spring Launch",
        brandId: "brand-1",
        brand: { brandName: "Acme Co", name: null },
        paymentPerVideo: 0,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-b" }],
      },
    ]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalMembers).toBe(2);
    expect(body.totalVideos).toBe(3);
    expect(body.totalViews).toBe(3600);

    const byId = Object.fromEntries(
      body.members.map((m: { creatorId: string }) => [m.creatorId, m]),
    );
    expect(byId["creator-a"].totalViews).toBe(3500);
    expect(byId["creator-a"].videoCount).toBe(2);
    // MONEY is included for a brand: the brand's accrued spend on this creator.
    expect(byId["creator-a"].totalEarnings).toBe(300);
    expect(byId["creator-b"].totalEarnings).toBe(0);
    // Hero earnings KPI reconciles with the members-table total.
    expect(body.hero.totalEarnings).toBe(300);
    // ...but the LEADERBOARD section deliberately stays money-free on the
    // brand dashboard (its money lives on the payments roster + members
    // table). Only the COMMUNITY scope joins earnings onto leaderboard rows.
    expect(body.leaderboard.length).toBeGreaterThan(0);
    for (const entry of body.leaderboard) {
      expect(entry).not.toHaveProperty("totalEarnings");
    }
  });

  it("never pins a single campaignId on the scheduledPost lane (group by userId)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    await GET(req());

    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalled();
    for (const call of mockPrisma.scheduledPost.findMany.mock.calls) {
      const where = call[0].where;
      expect(where.userId.in).toEqual(["creator-a", "creator-b"]);
      expect(where.status).toBe("PUBLISHED");
      // A concrete string campaignId would re-introduce the single-campaign bug.
      expect(typeof where.campaignId).not.toBe("string");
    }
  });

  it("produces only finite numbers across the serialized payload", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: null,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
    ]);
    const res = await GET(req());
    const body = await res.json();
    const a = body.members.find(
      (m: { creatorId: string }) => m.creatorId === "creator-a",
    );
    expect(a.totalViews).toBe(0);
    expect(a.videoCount).toBe(1);
    expect(Number.isNaN(a.totalViews)).toBe(false);
    expect(Number.isFinite(body.hero.totalEarnings)).toBe(true);
    expect(Number.isFinite(body.hero.totalViews)).toBe(true);
  });
});

describe("GET /api/brand/dashboard · brand single-campaign band (PlatformPost-backed)", () => {
  beforeEach(() => {
    stubBrand();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a", joinedAt: new Date() },
      { creatorId: "creator-b", joinedAt: new Date() },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
      { id: "creator-b", name: "Bob", image: null },
    ]);
    // The brand's single campaign name resolver.
    mockPrisma.campaign.findFirst.mockResolvedValue({ name: "Spring Launch" });
    // PlatformPost is the POPULATED source (hero + members read it). The
    // ScheduledPost lane stays EMPTY — proving the band loads from PlatformPost.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-a1",
        viewCount: 1000,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        id: "pp-a2",
        viewCount: 2500,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        id: "pp-b1",
        viewCount: 300,
        connectedAccountId: "acc-b",
        connectedAccount: { userId: "creator-b" },
        unifiedVideoLink: null,
      },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Spring Launch",
        brandId: "brand-1",
        brand: { brandName: "Acme Co", name: null },
        paymentPerVideo: 150,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-a" }],
      },
      {
        userId: "creator-b",
        name: "Spring Launch",
        brandId: "brand-1",
        brand: { brandName: "Acme Co", name: null },
        paymentPerVideo: 50,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-b" }],
      },
    ]);
    // The ScheduledPost attribution lane is EMPTY for this brand (the bug).
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  });

  it("populates campaigns.brandCampaign from PlatformPost data (NOT the empty ScheduledPost lane)", async () => {
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    // The community-shaped (ScheduledPost-backed) campaign visuals stay empty…
    expect(body.campaigns.performance).toEqual([]);
    // …but the brand single-campaign bundle is POPULATED from PlatformPost.
    const bc = body.campaigns.brandCampaign;
    expect(bc).toBeDefined();
    expect(bc.campaignName).toBe("Spring Launch");
    expect(bc.totalViews).toBe(3800); // 1000 + 2500 + 300
    expect(bc.totalVideos).toBe(3); // de-duped per creator: 2 + 1
    // Per-creator rows sorted by views desc, with brand-scoped earnings (spend).
    expect(bc.byCreator.map((r: { creatorId: string }) => r.creatorId)).toEqual([
      "creator-a",
      "creator-b",
    ]);
    const a = bc.byCreator[0];
    expect(a.views).toBe(3500);
    expect(a.videos).toBe(2);
    expect(a.earnings).toBe(300); // 2 videos × $150 — the brand's accrued spend
    const b = bc.byCreator[1];
    expect(b.views).toBe(300);
    expect(b.earnings).toBe(50); // 1 video × $50
  });

  it("includes the videos-per-platform count on content (de-duped combined total)", async () => {
    // Re-stub content PlatformPost read to carry platform + a cross-posted video.
    // buildOrgDashboard runs aggregateContent over the SAME platformPost mock; we
    // assert the additive platformVideos field is present + shaped.
    const res = await GET(req());
    const body = await res.json();
    expect(body.content.platformVideos).toBeDefined();
    expect(body.content.platformVideos).toHaveLength(4); // IG/TikTok/YouTube/Facebook
    expect(typeof body.content.totalVideosDeduped).toBe("number");
  });

  it("omits brandCampaign rows for creators with zero brand-scoped activity", async () => {
    // creator-b has NO posts on this brand → excluded from the campaign rows.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 1000,
        connectedAccountId: "acc-a",
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
    ]);
    const res = await GET(req());
    const body = await res.json();
    const ids = body.campaigns.brandCampaign.byCreator.map(
      (r: { creatorId: string }) => r.creatorId,
    );
    expect(ids).toEqual(["creator-a"]);
  });
});
