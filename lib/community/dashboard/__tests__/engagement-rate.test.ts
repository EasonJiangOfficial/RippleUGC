/**
 * Unit tests for the ENGAGEMENT-RATE-OVER-TIME series (`trends.engagementRate`)
 * added to `aggregateTrends` for the brand Trends band.
 *
 * Pinned invariants:
 *  - Per-UTC-day rate = (likes + comments) ÷ views over the posts POSTED that
 *    day, bucketed by `postedAt`.
 *  - The series is zero-seeded for EVERY day in the window (continuous x-axis)
 *    and follows the 30d/90d window toggle.
 *  - Null-safety: null likes/comments/views coalesce to 0; a day with zero
 *    views has `rate: 0` — NEVER NaN/Infinity (even when interactions > 0).
 *  - Posts with no `postedAt` are skipped (can't be bucketed).
 *  - The series rides on the SAME windowed PlatformPost fetch as the other
 *    trend series (no extra query).
 *
 * Only prisma is mocked — the real aggregation logic runs through it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { aggregateTrends } from "@/lib/community/dashboard/trends";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A Date `daysAgo` days before now, at noon UTC (dodges day boundaries). */
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return new Date(d.getTime() - days * DAY_MS);
}

/** YYYY-MM-DD (UTC) — mirrors the module's bucket key. */
function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

interface PostStub {
  viewCount?: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
}

/** A PlatformPost row shaped like the trends select. */
function post(stub: PostStub) {
  return {
    viewCount: stub.viewCount ?? null,
    likeCount: stub.likeCount ?? null,
    commentCount: stub.commentCount ?? null,
    platform: "INSTAGRAM",
    postedAt: stub.postedAt ?? null,
    connectedAccountId: "acc-1",
    manualEarningsOverride: null,
    excludeFromEarnings: false,
    connectedAccount: { userId: "creator-a" },
    unifiedVideoLink: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
});

describe("aggregateTrends · engagementRate series", () => {
  it("zero-seeds every UTC day in the 30d window (continuous x-axis)", async () => {
    const trends = await aggregateTrends(["creator-a"], "30d", "org-1");
    expect(trends.engagementRate).toHaveLength(trends.cadence.length);
    expect(trends.engagementRate!.length).toBeGreaterThanOrEqual(30);
    for (const point of trends.engagementRate!) {
      expect(point).toEqual({
        date: point.date,
        views: 0,
        interactions: 0,
        rate: 0,
      });
    }
    // Day keys line up with the other series.
    expect(trends.engagementRate!.map((p) => p.date)).toEqual(
      trends.cadence.map((p) => p.date),
    );
  });

  it("widens with the 90d window toggle", async () => {
    const trends = await aggregateTrends(["creator-a"], "90d", "org-1");
    expect(trends.engagementRate!.length).toBeGreaterThanOrEqual(90);
  });

  it("computes (likes + comments) ÷ views per posted day, aggregated across posts", async () => {
    const day = daysAgo(3);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 600, likeCount: 30, commentCount: 6, postedAt: day }),
      post({ viewCount: 400, likeCount: 4, commentCount: 0, postedAt: day }),
    ]);
    const trends = await aggregateTrends(["creator-a"], "30d", "org-1");
    const point = trends.engagementRate!.find((p) => p.date === dayKey(day));
    expect(point).toEqual({
      date: dayKey(day),
      views: 1000,
      interactions: 40,
      rate: 0.04,
    });
  });

  it("a zero-views day with interactions has rate 0 — never NaN/Infinity", async () => {
    const day = daysAgo(2);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 0, likeCount: 12, commentCount: 3, postedAt: day }),
    ]);
    const trends = await aggregateTrends(["creator-a"], "30d", "org-1");
    const point = trends.engagementRate!.find((p) => p.date === dayKey(day));
    expect(point).toEqual({
      date: dayKey(day),
      views: 0,
      interactions: 15,
      rate: 0,
    });
  });

  it("coalesces null views/likes/comments to 0", async () => {
    const day = daysAgo(1);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({
        viewCount: null,
        likeCount: null,
        commentCount: null,
        postedAt: day,
      }),
      post({ viewCount: 100, likeCount: null, commentCount: 5, postedAt: day }),
    ]);
    const trends = await aggregateTrends(["creator-a"], "30d", "org-1");
    const point = trends.engagementRate!.find((p) => p.date === dayKey(day));
    expect(point).toEqual({
      date: dayKey(day),
      views: 100,
      interactions: 5,
      rate: 0.05,
    });
  });

  it("skips posts with no postedAt (can't be bucketed into a day)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ viewCount: 100, likeCount: 50, postedAt: null }),
    ]);
    const trends = await aggregateTrends(["creator-a"], "30d", "org-1");
    for (const point of trends.engagementRate!) {
      expect(point.views).toBe(0);
      expect(point.interactions).toBe(0);
      expect(point.rate).toBe(0);
    }
  });

  it("rides the same single windowed PlatformPost fetch as the other series", async () => {
    await aggregateTrends(["creator-a"], "30d", "org-1");
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
    const select = mockPrisma.platformPost.findMany.mock.calls[0][0].select;
    expect(select.likeCount).toBe(true);
    expect(select.commentCount).toBe(true);
  });

  it("an empty member list still returns a fully zero-seeded series", async () => {
    const trends = await aggregateTrends([], "30d", "org-1");
    expect(trends.engagementRate!.length).toBeGreaterThanOrEqual(30);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});
