/**
 * Integration tests for the REDESIGNED visual bundles on
 * GET /api/community/dashboard (hero + trends + creators + content).
 *
 * The existing `route.test.ts` covers auth, the legacy flat totals, BUG-A
 * cross-campaign grouping, earnings, and the leaderboard. THESE tests pin the
 * new 16-visual payload end-to-end through the route (only prisma + the leader
 * guard + the image resolver are mocked):
 *  - Empty community → a fully zeroed-but-shaped payload (every bundle present
 *    EXCEPT `campaigns`, which community never ships), and money NEVER
 *    reaches a non-leader.
 *  - A single member with PlatformPost content flows into hero/trends/creators/
 *    content.
 *  - Every numeric field is finite (no NaN leaks across the serialization
 *    boundary).
 *  - `campaigns` is ALWAYS `undefined` on this route — community never runs
 *    the per-campaign aggregation (owner 2026-07-17 dropped the Campaigns
 *    band; see `lib/dashboard/org-dashboard.ts`). Kept as an explicit assert
 *    in each scenario below rather than a single dedicated test, since the
 *    field must stay absent across every shape of the payload (empty, 90d
 *    window, no-attribution member).
 *
 * Edge cases asserted: empty community, a single member, all-null viewCounts,
 * a window with no data, and a member with no campaigns.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  payment: { groupBy: vi.fn() },
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  postTarget: { findMany: vi.fn() },
  // @handle decoration for the TOP leaderboard rows (attachLeaderboardAccounts).
  connectedAccount: { findMany: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/dashboard/route";

function req(window?: string): NextRequest {
  const qs = window ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/community/dashboard${qs}`);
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

const DAY_MS = 24 * 60 * 60 * 1000;
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return new Date(d.getTime() - days * DAY_MS);
}

/** Recursively assert no number anywhere in the payload is NaN. */
function expectNoNaNDeep(value: unknown, path = "$"): void {
  if (typeof value === "number") {
    expect(Number.isNaN(value), `NaN at ${path}`).toBe(false);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => expectNoNaNDeep(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) expectNoNaNDeep(v, `${path}.${k}`);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.payment.groupBy.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/community/dashboard · empty community · visual bundles", () => {
  it("returns every bundle fully zeroed-but-shaped (no gaps, no NaN)", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req("30d"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.window).toBe("30d");

    // Hero: zeroed totals + flat null deltas.
    expect(body.hero.totalMembers).toBe(0);
    expect(body.hero.totalVideos).toBe(0);
    expect(body.hero.totalViews).toBe(0);
    expect(body.hero.totalEarnings).toBe(0);
    for (const key of ["members", "videos", "views", "earnings"]) {
      expect(body.hero.deltas[key].deltaPct).toBeNull();
      expect(body.hero.deltas[key].direction).toBe("flat");
    }

    // Trends: zero-seeded continuous series even with no members.
    expect(body.trends.viewsByPlatform.length).toBeGreaterThanOrEqual(30);
    expect(body.trends.cadence.length).toBe(body.trends.viewsByPlatform.length);

    // Creators: zeroed activity + empty lists.
    expect(body.creators.activity).toMatchObject({ active: 0, dormant: 0, total: 0 });
    expect(body.creators.engagement).toEqual([]);

    // Campaigns: the bundle is omitted entirely for community (no aggregation
    // runs — see lib/dashboard/org-dashboard.ts).
    expect(body.campaigns).toBeUndefined();

    // Content: every platform slice + every bucket present (IG/TT/YT/FB).
    expect(body.content.platformViews).toHaveLength(4);
    expect(body.content.viewDistribution.length).toBeGreaterThan(0);
    expect(body.content.topVideos).toEqual([]);

    expectNoNaNDeep(body);
  });

  it("falls back to the 30d window for an unknown window param", async () => {
    stubLeader();
    const res = await GET(req("bogus"));
    const body = await res.json();
    expect(body.window).toBe("30d");
  });
});

describe("GET /api/community/dashboard · single member · visual bundles", () => {
  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "solo", joinedAt: daysAgo(10) },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "solo", name: "Solo", image: null },
    ]);
  });

  it("flows PlatformPost content into hero/trends/creators/content bundles", async () => {
    // ScheduledPost rollup (legacy totals + members table + creators identities).
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "solo",
        updatedAt: daysAgo(3),
        targets: [{ platformPost: { viewCount: 1000 } }],
      },
    ]);
    // Solo's paying campaign — $200/video on account acc-solo (read by
    // aggregateMemberEarnings; earnings now use the current rate × all posts).
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "solo",
        name: "Solo Campaign",
        brandId: null,
        brand: null,
        paymentPerVideo: 200,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-solo" }],
      },
    ]);
    // PlatformPost set powers hero/trends/creators/content + earnings.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        platformPostId: "pp-1",
        platform: "INSTAGRAM",
        mediaUrl: "https://cdn.example.com/a.jpg",
        caption: "hello",
        viewCount: 1000,
        likeCount: 80,
        commentCount: 20,
        postedAt: daysAgo(3),
        excludeFromEarnings: false,
        connectedAccountId: "acc-solo",
        connectedAccount: { userId: "solo" },
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET(req("30d"));
    const body = await res.json();

    expect(res.status).toBe(200);

    // Hero totals come from PlatformPost (1 video, 1000 views, $200 earnings).
    expect(body.hero.totalMembers).toBe(1);
    expect(body.hero.totalVideos).toBe(1);
    expect(body.hero.totalViews).toBe(1000);
    expect(body.hero.totalEarnings).toBe(200);

    // Trends: the day-3 bucket carries the 1000 IG views.
    const dayKey = daysAgo(3).toISOString().slice(0, 10);
    const point = body.trends.viewsByPlatform.find((p: { date: string }) => p.date === dayKey);
    expect(point.INSTAGRAM).toBe(1000);
    expect(point.total).toBe(1000);

    // Creators: the member is active, engagement rate = 100/1000.
    expect(body.creators.activity.active).toBe(1);
    const eng = body.creators.engagement.find((r: { creatorId: string }) => r.creatorId === "solo");
    expect(eng.rate).toBeCloseTo(0.1, 10);

    // Content: top video proxied + creator name attached.
    expect(body.content.topVideos).toHaveLength(1);
    expect(body.content.topVideos[0].creatorName).toBe("Solo");
    expect(body.content.topVideos[0].views).toBe(1000);
    const igSlice = body.content.platformViews.find((s: { platform: string }) => s.platform === "INSTAGRAM");
    expect(igSlice.views).toBe(1000);

    expectNoNaNDeep(body);
  });

  it("never returns earnings to a non-leader (guard short-circuits)", async () => {
    const forbidden = new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: forbidden,
    });

    const res = await GET(req("30d"));
    expect(res.status).toBe(403);
    // No aggregation ran — money never computed for a non-leader.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("coalesces all-null viewCounts to 0 across every bundle (no NaN)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "solo",
        updatedAt: daysAgo(2),
        targets: [{ platformPost: { viewCount: null } }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        platformPostId: "pp-1",
        platform: "TIKTOK",
        mediaUrl: null,
        caption: null,
        viewCount: null,
        likeCount: null,
        commentCount: null,
        postedAt: daysAgo(2),
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: null,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: null,
        connectedAccount: { userId: "solo" },
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET(req("30d"));
    const body = await res.json();

    expect(body.hero.totalViews).toBe(0);
    expect(body.hero.totalEarnings).toBe(0);
    // One post still counts as a video in the de-duped hero rollup.
    expect(body.hero.totalVideos).toBe(1);
    expect(body.content.topVideos[0].views).toBe(0);
    expect(body.content.topVideos[0].thumbnailUrl).toBeNull();
    expectNoNaNDeep(body);
  });

  it("returns zeroed series for the 90d window when no posts fall inside it", async () => {
    // No PlatformPost rows at all → trends + hero all zero, but shaped.
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

    const res = await GET(req("90d"));
    const body = await res.json();

    expect(body.window).toBe("90d");
    expect(body.trends.viewsByPlatform.length).toBeGreaterThanOrEqual(90);
    expect(body.trends.viewsByPlatform.reduce((s: number, p: { total: number }) => s + p.total, 0)).toBe(0);
    expect(body.campaigns).toBeUndefined();
    expectNoNaNDeep(body);
  });

  it("yields no campaign attribution when the member has no published campaign posts", async () => {
    // Member has PlatformPost content but no PUBLISHED+campaign ScheduledPosts.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        platformPostId: "pp-1",
        platform: "YOUTUBE",
        mediaUrl: null,
        caption: null,
        viewCount: 500,
        likeCount: 10,
        commentCount: 2,
        postedAt: daysAgo(1),
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: null,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: null,
        connectedAccount: { userId: "solo" },
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET(req("30d"));
    const body = await res.json();

    // Content/hero still reflect the post; campaigns is omitted (community
    // never ships the bundle regardless of attribution).
    expect(body.hero.totalViews).toBe(500);
    expect(body.campaigns).toBeUndefined();
  });
});
