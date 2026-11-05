/**
 * Edge-case unit tests for the TRENDS aggregations (visuals 1–4) + the hero
 * period-over-period KPIs (visual 16) in `lib/community/dashboard/trends.ts`.
 *
 * These pin the data-correctness invariants the leader dashboard depends on:
 *  - Views/cadence/earnings source from `PlatformPost` across each member's
 *    CONNECTED ACCOUNTS (never a single campaignId), grouped by member userId.
 *  - Earnings use the CURRENT campaign rate per connected account (NOT a per-post
 *    snapshot), override-first, so the trend/hero numbers reconcile with the
 *    members table.
 *  - Series are zero-seeded for every UTC day in the window (continuous x-axis)
 *    and every number coalesces null views/earnings to 0 — NEVER NaN.
 *  - Cross-platform posts (one UnifiedVideo) pay ONCE and count as one video.
 *
 * Edge cases asserted: empty community (no members), members with zero posts,
 * all-null viewCounts, a single member, posts with no postedAt, a creator on
 * multiple platforms (dedup), and a window with no in-window data.
 *
 * Only prisma is mocked (real aggregation logic runs through it). Money paths
 * here are leader-only metrics — the tests assert correct accrual, never that a
 * member-facing path receives them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

// ── Mock Prisma — the real trends helpers read through this. ─────────────────
const mockPrisma = vi.hoisted(() => ({
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  // Earnings now read the members' CURRENT campaign rate per connected account.
  campaign: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  aggregateTrends,
  aggregateHeroKpis,
} from "@/lib/community/dashboard/trends";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

// ── Date helpers — build fixtures relative to "now" so windows stay valid. ───
const DAY_MS = 24 * 60 * 60 * 1000;

/** A Date `daysAgo` days before now (defaults to noon UTC to dodge boundary). */
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return new Date(d.getTime() - days * DAY_MS);
}

/** YYYY-MM-DD (UTC) for a date — mirrors the module's bucket key. */
function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

interface PostStub {
  viewCount?: number | null;
  platform?: DashboardPlatform;
  postedAt?: Date | null;
  /** Owning connected account — maps to a campaign rate via the campaign mock. */
  accountId?: string;
  /** Manual per-video override (override-first), or null. */
  override?: number | null;
  userId?: string;
  unifiedVideoId?: string | null;
}

let postSeq = 0;

/** Build a PlatformPost row shaped like the trends select (current-rate model). */
function post(stub: PostStub) {
  const userId = stub.userId ?? "creator-a";
  postSeq += 1;
  return {
    // Same-video identity (the hero's best-copy count groups on these).
    id: `pp-${postSeq}`,
    platformPostId: `media-${postSeq}`,
    permalinkUrl: null,
    viewCount: stub.viewCount ?? null,
    platform: stub.platform ?? "INSTAGRAM",
    postedAt: stub.postedAt ?? null,
    // Default the account to a per-member id so a single campaign row can map it.
    connectedAccountId: stub.accountId ?? `acc-${userId}`,
    manualEarningsOverride: stub.override ?? null,
    connectedAccount: { userId },
    unifiedVideoLink: stub.unifiedVideoId
      ? { unifiedVideoId: stub.unifiedVideoId }
      : null,
  };
}

/** Build a Campaign row shaped like buildAccountToCampaign's select. */
function earnCampaign(opts: {
  accountIds: string[];
  pay: number;
  minViews?: number;
  bonuses?: { views: number; bonus: number }[] | null;
  mode?: string;
}) {
  return {
    paymentPerVideo: opts.pay,
    basePayMinViews: opts.minViews ?? 0,
    viewBonuses: opts.bonuses ?? null,
    viewBonusMode: opts.mode ?? "MAX",
    connectedAccounts: opts.accountIds.map((id) => ({ id })),
  };
}

/** Assert no field in a numeric series is NaN. */
function expectNoNaN(values: readonly number[]): void {
  for (const v of values) expect(Number.isNaN(v)).toBe(false);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
});

describe("aggregateTrends · empty community (no members)", () => {
  it("never queries PlatformPost and returns zero-seeded series", async () => {
    const trends = await aggregateTrends([], "30d", "community-1");

    // No members → no PlatformPost scan at all.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();

    expect(trends.window).toBe("30d");
    // 30d window is zero-seeded for a continuous x-axis (≈30 days).
    expect(trends.viewsByPlatform.length).toBeGreaterThanOrEqual(30);
    expect(trends.cadence.length).toBe(trends.viewsByPlatform.length);
    expect(trends.earnings.length).toBe(trends.viewsByPlatform.length);
    expect(trends.newMembers.length).toBe(trends.viewsByPlatform.length);

    // Every seeded point is a real zero, not NaN/undefined.
    for (const p of trends.viewsByPlatform) {
      expect(p.total).toBe(0);
      expect(p.INSTAGRAM + p.TIKTOK + p.YOUTUBE + p.FACEBOOK).toBe(0);
    }
    expectNoNaN(trends.cadence.map((c) => c.posts));
    expectNoNaN(trends.earnings.map((e) => e.earnings));
    expectNoNaN(trends.newMembers.map((m) => m.cumulative));
  });

  it("90d window seeds ~90 continuous days", async () => {
    const trends = await aggregateTrends([], "90d", "community-1");
    expect(trends.window).toBe("90d");
    expect(trends.viewsByPlatform.length).toBeGreaterThanOrEqual(90);
    // Days are strictly ascending and unique.
    const dates = trends.viewsByPlatform.map((p) => p.date);
    expect(new Set(dates).size).toBe(dates.length);
    expect([...dates].sort()).toEqual(dates);
  });
});

describe("aggregateTrends · member with zero posts", () => {
  it("returns zeroed series (no throw) when a member has no PlatformPosts", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");
    const totalViews = trends.viewsByPlatform.reduce((s, p) => s + p.total, 0);
    const totalPosts = trends.cadence.reduce((s, c) => s + c.posts, 0);
    const totalEarn = trends.earnings.reduce((s, e) => s + e.earnings, 0);
    expect(totalViews).toBe(0);
    expect(totalPosts).toBe(0);
    expect(totalEarn).toBe(0);
  });
});

describe("aggregateTrends · all-null viewCounts", () => {
  it("coalesces null views to 0 across views/cadence/earnings (no NaN)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: null, postedAt: daysAgo(2), platform: "TIKTOK" }),
      post({ viewCount: null, postedAt: daysAgo(5), platform: "YOUTUBE" }),
    ]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");

    const totalViews = trends.viewsByPlatform.reduce((s, p) => s + p.total, 0);
    expect(totalViews).toBe(0);
    expectNoNaN(trends.viewsByPlatform.map((p) => p.total));
    // The two posts still register on the cadence (a post with 0 views is still
    // a post).
    const totalPosts = trends.cadence.reduce((s, c) => s + c.posts, 0);
    expect(totalPosts).toBe(2);
    expectNoNaN(trends.cadence.map((c) => c.posts));
    expectNoNaN(trends.earnings.map((e) => e.earnings));
  });
});

describe("aggregateTrends · single member, real data", () => {
  it("buckets views by platform + day and counts cadence", async () => {
    const d2 = daysAgo(2);
    const d5 = daysAgo(5);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 1000, postedAt: d2, platform: "INSTAGRAM", userId: "solo" }),
      post({ viewCount: 250, postedAt: d2, platform: "TIKTOK", userId: "solo" }),
      post({ viewCount: 4000, postedAt: d5, platform: "YOUTUBE", userId: "solo" }),
    ]);

    const trends = await aggregateTrends(["solo"], "30d", "community-1");

    const day2 = trends.viewsByPlatform.find((p) => p.date === dayKey(d2))!;
    expect(day2.INSTAGRAM).toBe(1000);
    expect(day2.TIKTOK).toBe(250);
    expect(day2.YOUTUBE).toBe(0);
    expect(day2.total).toBe(1250);

    const day5 = trends.viewsByPlatform.find((p) => p.date === dayKey(d5))!;
    expect(day5.YOUTUBE).toBe(4000);
    expect(day5.total).toBe(4000);

    expect(trends.cadence.find((c) => c.date === dayKey(d2))!.posts).toBe(2);
    expect(trends.cadence.find((c) => c.date === dayKey(d5))!.posts).toBe(1);

    // Scans PlatformPost via connected accounts, never a campaignId.
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["solo"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where).not.toHaveProperty("campaignId");
  });
});

describe("aggregateTrends · FACEBOOK is a first-class platform", () => {
  it("lands a Facebook post's views in the FACEBOOK series (hand-checked)", async () => {
    const d3 = daysAgo(3);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 800, postedAt: d3, platform: "FACEBOOK", userId: "solo" }),
      post({ viewCount: 200, postedAt: d3, platform: "INSTAGRAM", userId: "solo" }),
    ]);

    const trends = await aggregateTrends(["solo"], "30d", "community-1");

    const day3 = trends.viewsByPlatform.find((p) => p.date === dayKey(d3))!;
    // 800 FB + 200 IG, FB in its own stack key — never NaN, never dropped.
    expect(day3.FACEBOOK).toBe(800);
    expect(day3.INSTAGRAM).toBe(200);
    expect(day3.TIKTOK).toBe(0);
    expect(day3.YOUTUBE).toBe(0);
    expect(day3.total).toBe(1000);
    // Cadence counts the FB post like any other.
    expect(trends.cadence.find((c) => c.date === dayKey(d3))!.posts).toBe(2);
    // Every other day's FACEBOOK key is a seeded 0 (continuous stack).
    for (const p of trends.viewsByPlatform) {
      expect(Number.isNaN(p.FACEBOOK)).toBe(false);
      if (p.date !== dayKey(d3)) expect(p.FACEBOOK).toBe(0);
    }
  });
});

describe("aggregateTrends · posts with no postedAt", () => {
  it("drops null-postedAt posts from every dated series (no crash)", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ accountIds: ["acc-creator-a"], pay: 500 }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 9999, postedAt: null, platform: "INSTAGRAM" }),
      post({ viewCount: 9999, postedAt: null }),
    ]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");

    expect(trends.viewsByPlatform.reduce((s, p) => s + p.total, 0)).toBe(0);
    expect(trends.cadence.reduce((s, c) => s + c.posts, 0)).toBe(0);
    expect(trends.earnings.reduce((s, e) => s + e.earnings, 0)).toBe(0);
  });
});

describe("aggregateTrends · creator on multiple platforms (dedup earnings)", () => {
  it("pays a cross-platform UnifiedVideo ONCE on the max-views post", async () => {
    const day = daysAgo(3);
    // m1's account pays $200/video at the CURRENT campaign rate.
    mockPrisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ accountIds: ["acc-m1"], pay: 200 }),
    ]);
    // Same UnifiedVideo posted to 3 platforms; max views = 5000 (YouTube).
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({
        viewCount: 1000,
        postedAt: day,
        platform: "INSTAGRAM",
        userId: "m1",
        unifiedVideoId: "uv-1",
      }),
      post({
        viewCount: 3000,
        postedAt: day,
        platform: "TIKTOK",
        userId: "m1",
        unifiedVideoId: "uv-1",
      }),
      post({
        viewCount: 5000,
        postedAt: day,
        platform: "YOUTUBE",
        userId: "m1",
        unifiedVideoId: "uv-1",
      }),
    ]);

    const trends = await aggregateTrends(["m1"], "30d", "community-1");

    // Views are RAW reach: all three platforms' views are stacked.
    const dayPoint = trends.viewsByPlatform.find((p) => p.date === dayKey(day))!;
    expect(dayPoint.total).toBe(9000);
    expect(dayPoint.INSTAGRAM).toBe(1000);
    expect(dayPoint.TIKTOK).toBe(3000);
    expect(dayPoint.YOUTUBE).toBe(5000);
    // Cadence counts every post (reach), 3 posts on that day.
    expect(trends.cadence.find((c) => c.date === dayKey(day))!.posts).toBe(3);
    // Earnings pay ONCE for the unified video: $200 on that day, not $600.
    expect(trends.earnings.find((e) => e.date === dayKey(day))!.earnings).toBe(200);
    expect(trends.earnings.reduce((s, e) => s + e.earnings, 0)).toBe(200);
  });
});

describe("aggregateTrends · earnings use the CURRENT campaign rate (not snapshots)", () => {
  it("pays EVERY post at the account's current rate, even posts that never carried a snapshot", async () => {
    const d2 = daysAgo(2);
    const d4 = daysAgo(4);
    mockPrisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ accountIds: ["acc-creator-a"], pay: 10 }),
    ]);
    // Plain synced posts — no snapshot fields at all.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 5000, postedAt: d2 }),
      post({ viewCount: 1200, postedAt: d2 }),
      post({ viewCount: 90, postedAt: d4 }),
    ]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");
    // 3 videos × $10 = $30 — none would have paid under the old snapshot gate.
    expect(trends.earnings.reduce((s, e) => s + e.earnings, 0)).toBe(30);
    expect(trends.earnings.find((e) => e.date === dayKey(d2))!.earnings).toBe(20);
    expect(trends.earnings.find((e) => e.date === dayKey(d4))!.earnings).toBe(10);
    // The campaign query is scoped to the members (paying campaigns).
    const where = mockPrisma.campaign.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["creator-a"]);
    // "Paying campaign" = ANY pay component: base pay, flat CPM rate,
    // marginal CPM tiers, or view bonuses (Bugbot, PR #280).
    expect(where.OR).toEqual([
      { paymentPerVideo: { not: null } },
      { cpmRate: { not: null } },
      { cpmTiers: { not: Prisma.AnyNull } },
      { viewBonuses: { not: Prisma.AnyNull } },
    ]);
  });

  it("applies a manual override OVERRIDE-FIRST (bypassing base/bonus)", async () => {
    const day = daysAgo(2);
    mockPrisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ accountIds: ["acc-creator-a"], pay: 10 }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Standalone overridden post → $99 (not the $10 base rate).
      post({ viewCount: 5000, postedAt: day, override: 99 }),
      // Plain post → $10 base rate.
      post({ viewCount: 5000, postedAt: day }),
    ]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");
    expect(trends.earnings.find((e) => e.date === dayKey(day))!.earnings).toBe(109);
  });

  it("pays an overridden cross-platform UnifiedVideo its override ONCE", async () => {
    const day = daysAgo(2);
    mockPrisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ accountIds: ["acc-m1"], pay: 10 }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Override only on the NON-winning row — it must still win for the group.
      post({ viewCount: 1000, postedAt: day, userId: "m1", unifiedVideoId: "uv-1", override: 77 }),
      post({ viewCount: 5000, postedAt: day, userId: "m1", unifiedVideoId: "uv-1" }),
    ]);

    const trends = await aggregateTrends(["m1"], "30d", "community-1");
    // $77 once (the override), not $10 base and not $154.
    expect(trends.earnings.reduce((s, e) => s + e.earnings, 0)).toBe(77);
  });

  it("earns $0 for posts on accounts with no paying campaign (config miss)", async () => {
    const day = daysAgo(2);
    mockPrisma.campaign.findMany.mockResolvedValue([]); // no paying campaigns
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 5000, postedAt: day }),
    ]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");
    expect(trends.earnings.reduce((s, e) => s + e.earnings, 0)).toBe(0);
  });
});

describe("aggregateTrends · window with no in-window data", () => {
  it("queries with a windowed postedAt floor and returns zeroed series", async () => {
    // findMany is the windowed query — the route would already have filtered, so
    // simulate an empty result (all real posts predate the window).
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");

    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    // The window applies a postedAt >= start floor.
    expect(where.postedAt).toBeDefined();
    expect(where.postedAt.gte).toBeInstanceOf(Date);

    expect(trends.viewsByPlatform.reduce((s, p) => s + p.total, 0)).toBe(0);
    expect(trends.earnings.reduce((s, e) => s + e.earnings, 0)).toBe(0);
  });
});

describe("aggregateTrends · new-members series", () => {
  it("seeds cumulative from members who joined BEFORE the window", async () => {
    // 2 joined long before the window, 1 joined inside it.
    const inWindow = daysAgo(3);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(400) },
      { joinedAt: daysAgo(380) },
      { joinedAt: inWindow },
    ]);

    const trends = await aggregateTrends(["creator-a"], "30d", "community-1");

    // First day starts at the prior count (2).
    expect(trends.newMembers[0].cumulative).toBe(2);
    // The join inside the window bumps cumulative to 3 on its day.
    const joinPoint = trends.newMembers.find((m) => m.date === dayKey(inWindow))!;
    expect(joinPoint.joined).toBe(1);
    // The last point reflects all 3 members.
    expect(trends.newMembers[trends.newMembers.length - 1].cumulative).toBe(3);
    expectNoNaN(trends.newMembers.map((m) => m.cumulative));
    expectNoNaN(trends.newMembers.map((m) => m.joined));
  });
});

// ────────────────────────────── hero KPIs (16) ─────────────────────────────

describe("aggregateHeroKpis · empty community", () => {
  it("returns fully zeroed totals + flat deltas (no NaN) with no member posts", async () => {
    const hero = await aggregateHeroKpis([], "community-1");

    expect(hero.totalMembers).toBe(0);
    expect(hero.totalVideos).toBe(0);
    expect(hero.totalViews).toBe(0);
    expect(hero.totalEarnings).toBe(0);
    for (const key of ["members", "videos", "views", "earnings"] as const) {
      const d = hero.deltas[key];
      expect(d.current).toBe(0);
      expect(d.previous).toBe(0);
      // previous === 0 → deltaPct null (no divide-by-zero), direction flat.
      expect(d.deltaPct).toBeNull();
      expect(d.direction).toBe("flat");
    }
  });
});

describe("aggregateHeroKpis · all-null viewCounts", () => {
  it("coalesces null views to 0 and never produces NaN deltas", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(2) },
    ]);
    // Same set returned for the all-time and the 60d windowed query. No campaign
    // mock → no paying campaign → $0 earnings (the point here is null-view safety).
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: null, postedAt: daysAgo(2) }),
      post({ viewCount: null, postedAt: daysAgo(40) }),
    ]);

    const hero = await aggregateHeroKpis(["creator-a"], "community-1");

    expect(hero.totalViews).toBe(0);
    expect(Number.isNaN(hero.totalViews)).toBe(false);
    expect(Number.isNaN(hero.totalEarnings)).toBe(false);
    expect(hero.totalMembers).toBe(1);
    // 2 posts (de-duped: both standalone) → totalVideos 2.
    expect(hero.totalVideos).toBe(2);
    for (const key of ["videos", "views", "earnings"] as const) {
      expect(Number.isNaN(hero.deltas[key].current)).toBe(false);
      expect(Number.isNaN(hero.deltas[key].previous)).toBe(false);
    }
  });
});

describe("aggregateHeroKpis · single member, period-over-period delta", () => {
  it("computes an UP views delta for current vs prior 30d", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(10) },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // current window (<30d): 1000 views
      post({ viewCount: 1000, postedAt: daysAgo(5), userId: "solo" }),
      // prior window (30–60d): 400 views
      post({ viewCount: 400, postedAt: daysAgo(45), userId: "solo" }),
    ]);

    const hero = await aggregateHeroKpis(["solo"], "community-1");

    expect(hero.totalViews).toBe(1400);
    expect(hero.deltas.views.current).toBe(1000);
    expect(hero.deltas.views.previous).toBe(400);
    expect(hero.deltas.views.direction).toBe("up");
    // (1000-400)/400 = 150%
    expect(hero.deltas.views.deltaPct).toBe(150);
  });

  it("returns null deltaPct (not NaN/Infinity) when prior period is 0", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(3) },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 800, postedAt: daysAgo(4), userId: "solo" }),
    ]);

    const hero = await aggregateHeroKpis(["solo"], "community-1");

    expect(hero.deltas.views.previous).toBe(0);
    expect(hero.deltas.views.deltaPct).toBeNull();
    expect(hero.deltas.views.direction).toBe("up");
    expect(Number.isFinite(hero.deltas.views.current)).toBe(true);
  });
});

describe("aggregateHeroKpis · creator on multiple platforms (dedup videos)", () => {
  it("counts one UnifiedVideo across platforms as a single video", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(2) },
    ]);
    const day = daysAgo(5);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 100, postedAt: day, userId: "m1", unifiedVideoId: "uv-9" }),
      post({ viewCount: 700, postedAt: day, userId: "m1", unifiedVideoId: "uv-9" }),
      post({ viewCount: 300, postedAt: day, userId: "m1", unifiedVideoId: "uv-9" }),
    ]);

    const hero = await aggregateHeroKpis(["m1"], "community-1");

    // 3 platform rows, ONE de-duped video.
    expect(hero.totalVideos).toBe(1);
    // Views count the video once at its best copy (700), never the sum of
    // copies (1,100): the members table's rule (countMemberViewStats).
    expect(hero.totalViews).toBe(700);
    expect(hero.deltas.videos.current).toBe(1);
  });
});

describe("aggregateHeroKpis · a collab media shared by two members", () => {
  it("credits each member, so the hero equals the sum of the members-table rows (2 videos)", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(2) },
      { joinedAt: daysAgo(2) },
    ]);
    const a = post({ viewCount: 5000, postedAt: daysAgo(3), userId: "m1" });
    const b = post({ viewCount: 4800, postedAt: daysAgo(3), userId: "m2" });
    // One Instagram collab: both members' accounts sync the same media id.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { ...a, platformPostId: "ig-collab" },
      { ...b, platformPostId: "ig-collab" },
    ]);

    const [hero, table] = await Promise.all([
      aggregateHeroKpis(["m1", "m2"], "community-1"),
      // The members table's source (app/api/community/dashboard/aggregate.ts).
      aggregateMemberViewStats(["m1", "m2"]),
    ]);
    const rows = [...table.byCreator.values()];
    expect(hero.totalVideos).toBe(rows.reduce((s, r) => s + r.videosPosted, 0));
    expect(hero.totalViews).toBe(rows.reduce((s, r) => s + r.totalViews, 0));
    // The org-wide `totals` would read 1 video / 5,000: the hero must not.
    expect(hero.totalVideos).toBe(2);
    expect(hero.totalViews).toBe(9800);
    expect(hero.deltas.videos.current).toBe(2);
  });
});

// ── cpmMode REPLACE lane composition (Bugbot, PR #341) ──────────────────────
//
// REPLACE is non-additive: composing max(base, cpm) PER VIDEO then summing
// inflates totals (sum of maxes >= max of sums) and disagrees with the
// canonical computeAggregatePay member rollups. Deal lane SUMS compose once.
// Fixture: $25 base/video, CPM $10 per 1k views, REPLACE.
//   video A: 100 views    → base 25, cpm 1    (base-dominant)
//   video B: 10,000 views → base 25, cpm 100  (cpm-dominant)
// Lane sums: base 50, cpm 101 → max = 101 (the per-video bug paid 125).

function cpmCampaign(opts: {
  accountIds: string[];
  pay: number;
  cpmRate: number;
  cpmMode: string;
}) {
  return {
    paymentPerVideo: opts.pay,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "MAX",
    cpmRate: opts.cpmRate,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: opts.cpmMode,
    cpmMinViews: null,
    connectedAccounts: opts.accountIds.map((id) => ({ id })),
  };
}

describe("aggregateHeroKpis · cpmMode REPLACE composes on lane SUMS", () => {
  it("a two-video REPLACE deal totals max(baseSum, cpmSum), not the sum of per-video maxes", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(10) },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      cpmCampaign({
        accountIds: ["acc-solo"],
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
      }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 100, postedAt: daysAgo(5), userId: "solo", accountId: "acc-solo" }),
      post({ viewCount: 10_000, postedAt: daysAgo(6), userId: "solo", accountId: "acc-solo" }),
    ]);

    const hero = await aggregateHeroKpis(["solo"], "community-1");

    expect(hero.totalEarnings).toBe(101);
    expect(hero.deltas.earnings.current).toBe(101);
  });

  it("ADD mode is composition-order invariant (lanes simply sum)", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(10) },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      cpmCampaign({
        accountIds: ["acc-solo"],
        pay: 25,
        cpmRate: 10,
        cpmMode: "ADD",
      }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 100, postedAt: daysAgo(5), userId: "solo", accountId: "acc-solo" }),
      post({ viewCount: 10_000, postedAt: daysAgo(6), userId: "solo", accountId: "acc-solo" }),
    ]);

    const hero = await aggregateHeroKpis(["solo"], "community-1");
    expect(hero.totalEarnings).toBe(151);
  });

  it("two members on one campaign compose per member deal, never jointly", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(10) },
      { joinedAt: daysAgo(10) },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      cpmCampaign({
        accountIds: ["acc-a", "acc-b"],
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
      }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // a: base 25 vs cpm 1 → 25; b: base 25 vs cpm 100 → 100.
      post({ viewCount: 100, postedAt: daysAgo(5), userId: "a", accountId: "acc-a" }),
      post({ viewCount: 10_000, postedAt: daysAgo(6), userId: "b", accountId: "acc-b" }),
    ]);

    const hero = await aggregateHeroKpis(["a", "b"], "community-1");
    // Joint composition would be max(50, 101) = 101; per-member is 125.
    expect(hero.totalEarnings).toBe(125);
  });

  it("the earnings day-series composes per (deal × day)", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      cpmCampaign({
        accountIds: ["acc-solo"],
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
      }),
    ]);
    const day = daysAgo(5);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Same day: lanes sum first (base 50, cpm 101) then compose → 101,
      // never max(25,1) + max(25,100) = 125.
      post({ viewCount: 100, postedAt: day, userId: "solo", accountId: "acc-solo" }),
      post({ viewCount: 10_000, postedAt: day, userId: "solo", accountId: "acc-solo" }),
    ]);

    const trends = await aggregateTrends(["solo"], "30d", "community-1");
    expect(
      trends.earnings.find((e) => e.date === dayKey(day))!.earnings,
    ).toBe(101);
  });
});
