import { describe, it, expect } from "vitest";
import {
  buildPublicAnalyticsForRange,
  buildPublicDealViews,
  buildPublicPortfolioCharts,
  buildPublicPlatformViews,
  buildPublicViewDistribution,
  countUniquePublicVideos,
  dealViewsHasData,
  resolvePublicAnalytics,
} from "@/lib/marketplace/public-analytics";

const now = new Date("2026-08-24T15:00:00.000Z");

describe("public portfolio analytics", () => {
  it("splits views by platform without inventing earnings", () => {
    const slices = buildPublicPlatformViews([
      { platform: "INSTAGRAM", viewCount: 80 },
      { platform: "TIKTOK", viewCount: 20 },
    ]);
    expect(slices.find((s) => s.platform === "INSTAGRAM")).toEqual({
      platform: "INSTAGRAM",
      value: 80,
      pct: 80,
    });
    expect(JSON.stringify(slices)).not.toMatch(/earn|cpm|payout|\$/i);
  });

  it("does not put a missing view reading in the 0 bucket", () => {
    const buckets = buildPublicViewDistribution([
      { platform: "TIKTOK", viewCount: null },
      { platform: "TIKTOK", viewCount: 50 },
    ]);
    expect(buckets.find((b) => b.label === "0")?.count).toBe(0);
    expect(buckets.find((b) => b.label === "1-100")?.count).toBe(1);
  });

  it("does not add missing view readings into platform view totals", () => {
    const slices = buildPublicPlatformViews([
      { platform: "INSTAGRAM", viewCount: null },
      { platform: "INSTAGRAM", viewCount: 80 },
      { platform: "TIKTOK", viewCount: 20 },
    ]);
    expect(slices.find((s) => s.platform === "INSTAGRAM")?.value).toBe(80);
    expect(slices.find((s) => s.platform === "TIKTOK")?.value).toBe(20);
  });

  it("uses the same view-count buckets as creator analytics", () => {
    const buckets = buildPublicViewDistribution([
      { platform: "TIKTOK", viewCount: 0 },
      { platform: "TIKTOK", viewCount: 50 },
      { platform: "TIKTOK", viewCount: 12_000 },
    ]);
    expect(buckets.map((b) => b.label)).toEqual([
      "0",
      "1-100",
      "100-1K",
      "1K-10K",
      "10K-100K",
      "100K-1M",
      "1M+",
    ]);
    expect(buckets.find((b) => b.label === "1-100")?.count).toBe(1);
    expect(buckets.find((b) => b.label === "10K-100K")?.count).toBe(1);
  });

  it("buckets UGC deal views by UTC day and omits unnamed deals", () => {
    const dealViews = buildPublicDealViews(
      [
        {
          platform: "INSTAGRAM",
          viewCount: 40,
          postedAt: new Date("2026-08-24T01:00:00.000Z"),
          dealId: "d1",
          dealName: "GlowCo",
        },
        {
          platform: "TIKTOK",
          viewCount: 99,
          postedAt: new Date("2026-08-24T02:00:00.000Z"),
          dealId: "orphan",
          dealName: null,
        },
      ],
      now,
      3,
    );
    expect(dealViews.deals).toEqual([{ id: "d1", name: "GlowCo" }]);
    expect(dealViewsHasData(dealViews)).toBe(true);
    expect(dealViews.series[2]).toMatchObject({ date: "2026-08-24", d1: 40 });
  });

  it("never writes pay fields onto the public chart payload", () => {
    const charts = buildPublicPortfolioCharts(
      [
        {
          platform: "INSTAGRAM",
          viewCount: 100,
          likeCount: 8,
          commentCount: 2,
          postedAt: now,
          dealId: "d1",
          dealName: "GlowCo",
        },
      ],
      now,
    );
    expect(JSON.stringify(charts)).not.toMatch(/earn|cpm|payout|revenue/i);
    expect(charts.totalLikes).toBe(8);
    expect(charts.totalComments).toBe(2);
  });
});

describe("buildPublicAnalyticsForRange", () => {
  const posts = [
    {
      platform: "INSTAGRAM",
      viewCount: 100,
      likeCount: 4,
      commentCount: 1,
      postedAt: "2026-08-24T12:00:00.000Z",
      dealId: "d1",
      dealName: "GlowCo",
    },
    {
      platform: "TIKTOK",
      viewCount: 9_000,
      likeCount: 90,
      commentCount: 9,
      postedAt: "2026-06-01T12:00:00.000Z",
      dealId: "d1",
      dealName: "GlowCo",
    },
  ];

  it("1d only keeps posts inside the trailing day", () => {
    const day = buildPublicAnalyticsForRange(posts, "1d", { now });
    const all = buildPublicAnalyticsForRange(posts, "all", { now });
    const dayViews = day.charts.platformViews.reduce((s, r) => s + r.value, 0);
    const allViews = all.charts.platformViews.reduce((s, r) => s + r.value, 0);
    expect(dayViews).toBe(100);
    expect(allViews).toBe(9_100);
    expect(dayViews).not.toBe(allViews);
  });

  it("all-time series includes posts older than 366 days and matches donut totals", () => {
    const oldNow = new Date("2026-08-24T15:00:00.000Z");
    const posts = [
      {
        platform: "INSTAGRAM" as const,
        viewCount: 50,
        postedAt: "2024-01-01T12:00:00.000Z",
      },
      {
        platform: "INSTAGRAM" as const,
        viewCount: 10,
        postedAt: "2026-08-24T12:00:00.000Z",
      },
    ];
    const all = buildPublicAnalyticsForRange(posts, "all", { now: oldNow });
    const seriesViews = all.viewsSeries.reduce((s, p) => s + p.views, 0);
    const donutViews = all.charts.platformViews.reduce((s, r) => s + r.value, 0);
    expect(all.viewsSeries.some((p) => p.date === "2024-01-01" && p.views === 50)).toBe(true);
    expect(seriesViews).toBe(60);
    expect(donutViews).toBe(60);
  });
});

describe("countUniquePublicVideos", () => {
  it("counts a unified video on two platforms once", () => {
    const posts = [
      { platform: "INSTAGRAM", viewCount: 1, unifiedVideoId: "uv-1" },
      { platform: "TIKTOK", viewCount: 1, unifiedVideoId: "uv-1" },
    ];
    const charts = buildPublicPortfolioCharts(posts);
    expect(charts.platformVideos.reduce((s, r) => s + r.value, 0)).toBe(2);
    expect(charts.uniqueVideoCount).toBe(1);
    expect(countUniquePublicVideos(posts)).toBe(1);
  });
});

describe("resolvePublicAnalytics", () => {
  it("All time uses server charts when a truncated post slice is present", () => {
    const serverViews = [{ date: "2026-08-24", views: 9999 }];
    const slice = Array.from({ length: 400 }, () => ({
      platform: "INSTAGRAM",
      viewCount: 1,
      postedAt: "2026-08-24T12:00:00.000Z",
    }));
    const result = resolvePublicAnalytics(
      {
        analyticsPosts: slice,
        viewsSeries: serverViews,
        platformViews: [
          { platform: "INSTAGRAM", value: 9999, pct: 100 },
          { platform: "TIKTOK", value: 0, pct: 0 },
          { platform: "YOUTUBE", value: 0, pct: 0 },
          { platform: "FACEBOOK", value: 0, pct: 0 },
        ],
        platformVideos: [],
        viewDistribution: [],
        dealViews: { deals: [], series: [] },
        engagementSeries: [],
        totalLikes: 0,
        totalComments: 0,
        videoCount: 12,
      },
      "all",
    );
    expect(result.viewsSeries).toBe(serverViews);
    expect(result.charts.platformViews[0]?.value).toBe(9999);
    expect(result.charts.uniqueVideoCount).toBe(12);
  });
});
