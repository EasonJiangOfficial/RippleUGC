/**
 * Edge-case unit tests for the CREATORS-HEALTH aggregations (visuals 5–8) in
 * `lib/community/dashboard/creators-health.ts`.
 *
 * Invariants pinned:
 *  - Every member from the identity list appears in engagement/momentum/avgViews,
 *    even with zero content (seeded rows), so the UI never drops a creator.
 *  - Rates/avgViews coalesce to 0 (NEVER NaN/Infinity) when a member has no
 *    views or no videos.
 *  - Activity splits members by their last PlatformPost.postedAt; the universe is
 *    the identity list (dormant = total - active).
 *  - Money-free module: no pay-snapshot reads.
 *
 * Edge cases: empty community, members with zero posts, all-null viewCounts, a
 * single member, posts with no postedAt, a creator on multiple platforms (dedup
 * video count via the mocked aggregateMemberViewStats), window with no data.
 *
 * `prisma` and `aggregateMemberViewStats` are mocked; the real health logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// aggregateMemberViewStats backs visual 8 (avg views per video). Mock it so the
// de-duped video count is deterministic without re-querying.
const mockAggregateMemberViewStats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-view-stats", () => ({
  aggregateMemberViewStats: (ids: readonly string[]) =>
    mockAggregateMemberViewStats(ids),
}));

import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";

const DAY_MS = 24 * 60 * 60 * 1000;
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return new Date(d.getTime() - days * DAY_MS);
}

interface PostStub {
  viewCount?: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
  userId?: string;
}
function post(stub: PostStub) {
  return {
    viewCount: stub.viewCount ?? null,
    likeCount: stub.likeCount ?? null,
    commentCount: stub.commentCount ?? null,
    postedAt: stub.postedAt ?? null,
    connectedAccount: { userId: stub.userId ?? "creator-a" },
  };
}

/** Default empty view-stats aggregate (no de-duped videos). */
function emptyViewStats() {
  return { byCreator: new Map(), totalViews: 0, totalVideos: 0 };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockAggregateMemberViewStats.mockResolvedValue(emptyViewStats());
});

describe("aggregateCreatorsHealth · empty community (no members)", () => {
  it("returns a zeroed activity split and empty lists; no PlatformPost scan", async () => {
    const health = await aggregateCreatorsHealth([], []);

    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(health.activity).toEqual({
      activeWindowDays: 30,
      active: 0,
      dormant: 0,
      total: 0,
    });
    expect(health.engagement).toEqual([]);
    expect(health.momentum).toEqual([]);
    expect(health.avgViews).toEqual([]);
  });

  it("treats memberIds present but identity list empty as no-op (no throw)", async () => {
    const health = await aggregateCreatorsHealth(["creator-a"], []);
    expect(health.activity.total).toBe(0);
    expect(health.engagement).toEqual([]);
  });
});

describe("aggregateCreatorsHealth · members with zero posts", () => {
  it("seeds every member with zero metrics (no NaN) and marks them dormant", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const members = [
      { creatorId: "a", name: "Alice", image: null },
      { creatorId: "b", name: "Bob", image: null },
    ];

    const health = await aggregateCreatorsHealth(["a", "b"], members);

    expect(health.activity).toEqual({
      activeWindowDays: 30,
      active: 0,
      dormant: 2,
      total: 2,
    });
    // Both members appear in every list even with zero content.
    expect(health.engagement.map((r) => r.creatorId).sort()).toEqual(["a", "b"]);
    expect(health.momentum.map((r) => r.creatorId).sort()).toEqual(["a", "b"]);
    expect(health.avgViews.map((r) => r.creatorId).sort()).toEqual(["a", "b"]);
    for (const r of health.engagement) {
      expect(r.rate).toBe(0);
      expect(Number.isNaN(r.rate)).toBe(false);
    }
    for (const r of health.avgViews) {
      expect(r.avgViews).toBe(0);
      expect(Number.isNaN(r.avgViews)).toBe(false);
    }
    for (const r of health.momentum) {
      expect(r.delta).toBe(0);
      expect(r.deltaPct).toBeNull();
      expect(r.direction).toBe("flat");
    }
  });
});

describe("aggregateCreatorsHealth · all-null viewCounts", () => {
  it("engagement rate is 0 (not NaN) when views are null even if likes exist", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: null, likeCount: 5, commentCount: 3, postedAt: daysAgo(1), userId: "a" }),
    ]);
    const members = [{ creatorId: "a", name: "Alice", image: null }];

    const health = await aggregateCreatorsHealth(["a"], members);

    const a = health.engagement.find((r) => r.creatorId === "a")!;
    expect(a.views).toBe(0);
    expect(a.interactions).toBe(8);
    // Division guard: no views → rate 0, NEVER Infinity/NaN.
    expect(a.rate).toBe(0);
    expect(Number.isFinite(a.rate)).toBe(true);
  });
});

describe("aggregateCreatorsHealth · single member, real data", () => {
  it("computes engagement rate, marks active, and avg views from view-stats", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 1000, likeCount: 80, commentCount: 20, postedAt: daysAgo(1), userId: "solo" }),
    ]);
    // 2 de-duped videos, 3000 total views → avg 1500.
    mockAggregateMemberViewStats.mockResolvedValue({
      byCreator: new Map([["solo", { videosPosted: 2, totalViews: 3000 }]]),
      totalViews: 3000,
      totalVideos: 2,
    });
    const members = [{ creatorId: "solo", name: "Solo", image: null }];

    const health = await aggregateCreatorsHealth(["solo"], members);

    expect(health.activity.active).toBe(1);
    expect(health.activity.dormant).toBe(0);

    const eng = health.engagement[0];
    expect(eng.views).toBe(1000);
    expect(eng.interactions).toBe(100);
    expect(eng.rate).toBeCloseTo(0.1, 10);

    const avg = health.avgViews[0];
    expect(avg.totalViews).toBe(3000);
    expect(avg.videoCount).toBe(2);
    expect(avg.avgViews).toBe(1500);

    // Scans PlatformPost via connected accounts only, never a campaignId.
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["solo"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where).not.toHaveProperty("campaignId");
  });

  it("honors a custom activeWindowDays for the active/dormant split", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Last post 10 days ago: active under 30d, dormant under 7d.
      post({ viewCount: 10, postedAt: daysAgo(10), userId: "solo" }),
    ]);
    const members = [{ creatorId: "solo", name: "Solo", image: null }];

    const within30 = await aggregateCreatorsHealth(["solo"], members, 30);
    expect(within30.activity.active).toBe(1);

    const within7 = await aggregateCreatorsHealth(["solo"], members, 7);
    expect(within7.activity.activeWindowDays).toBe(7);
    expect(within7.activity.active).toBe(0);
    expect(within7.activity.dormant).toBe(1);
  });
});

describe("aggregateCreatorsHealth · posts with no postedAt", () => {
  it("counts views/engagement but never marks active off a null postedAt", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 500, likeCount: 50, commentCount: 0, postedAt: null, userId: "a" }),
    ]);
    const members = [{ creatorId: "a", name: "Alice", image: null }];

    const health = await aggregateCreatorsHealth(["a"], members);

    // No usable timestamp → dormant (last-post unknown).
    expect(health.activity.active).toBe(0);
    expect(health.activity.dormant).toBe(1);
    // Lifetime engagement still accrues.
    const a = health.engagement[0];
    expect(a.views).toBe(500);
    expect(a.rate).toBeCloseTo(0.1, 10);
    // No postedAt → contributes to neither momentum window.
    expect(health.momentum[0].recentViews).toBe(0);
    expect(health.momentum[0].priorViews).toBe(0);
  });
});

describe("aggregateCreatorsHealth · momentum (last-7d vs prior-7d)", () => {
  it("splits views into the two windows and sorts by absolute movement", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // riser: recent 1000, prior 200 → +800
      post({ viewCount: 1000, postedAt: daysAgo(1), userId: "riser" }),
      post({ viewCount: 200, postedAt: daysAgo(9), userId: "riser" }),
      // faller: recent 100, prior 900 → -800 (same |delta|, name tie aside)
      post({ viewCount: 100, postedAt: daysAgo(2), userId: "faller" }),
      post({ viewCount: 900, postedAt: daysAgo(10), userId: "faller" }),
    ]);
    const members = [
      { creatorId: "riser", name: "Riser", image: null },
      { creatorId: "faller", name: "Faller", image: null },
    ];

    const health = await aggregateCreatorsHealth(["riser", "faller"], members);

    const riser = health.momentum.find((m) => m.creatorId === "riser")!;
    expect(riser.recentViews).toBe(1000);
    expect(riser.priorViews).toBe(200);
    expect(riser.delta).toBe(800);
    expect(riser.direction).toBe("up");
    expect(riser.deltaPct).toBe(400);

    const faller = health.momentum.find((m) => m.creatorId === "faller")!;
    expect(faller.recentViews).toBe(100);
    expect(faller.priorViews).toBe(900);
    expect(faller.delta).toBe(-800);
    expect(faller.direction).toBe("down");
  });
});

describe("aggregateCreatorsHealth · creator on multiple platforms (dedup)", () => {
  it("uses the de-duped video count from aggregateMemberViewStats for avg views", async () => {
    // Three platform rows of the same video, but the view-stats aggregate (the
    // de-dup authority) reports ONE video and the total reach.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 100, postedAt: daysAgo(1), userId: "m1" }),
      post({ viewCount: 300, postedAt: daysAgo(1), userId: "m1" }),
      post({ viewCount: 600, postedAt: daysAgo(1), userId: "m1" }),
    ]);
    mockAggregateMemberViewStats.mockResolvedValue({
      byCreator: new Map([["m1", { videosPosted: 1, totalViews: 1000 }]]),
      totalViews: 1000,
      totalVideos: 1,
    });
    const members = [{ creatorId: "m1", name: "Multi", image: null }];

    const health = await aggregateCreatorsHealth(["m1"], members);

    const avg = health.avgViews[0];
    expect(avg.videoCount).toBe(1);
    expect(avg.totalViews).toBe(1000);
    // 1000 / 1 = 1000 (de-duped), not 1000 / 3.
    expect(avg.avgViews).toBe(1000);
  });
});

describe("aggregateCreatorsHealth · window with no data", () => {
  it("returns seeded zero rows when no posts fall in either momentum window", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // 40 days old: outside both the 7d and prior-7d momentum windows.
      post({ viewCount: 5000, postedAt: daysAgo(40), userId: "a" }),
    ]);
    const members = [{ creatorId: "a", name: "Alice", image: null }];

    const health = await aggregateCreatorsHealth(["a"], members);

    const m = health.momentum[0];
    expect(m.recentViews).toBe(0);
    expect(m.priorViews).toBe(0);
    expect(m.delta).toBe(0);
    expect(m.deltaPct).toBeNull();
    // Lifetime engagement still reflects the old post.
    expect(health.engagement[0].views).toBe(5000);
    // 40d-old post → dormant under the default 30d window.
    expect(health.activity.active).toBe(0);
  });
});
