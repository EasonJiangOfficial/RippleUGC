import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { getTrendingFeed } from "@/lib/inspiration/trending-feed";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

function trendVideoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "tv1",
    nicheId: "n1",
    platform: "TIKTOK",
    creatorHandle: "primary-creator",
    caption: null,
    hook: null,
    format: null,
    thumbnailUrl: null,
    postUrl: "https://t/tv1",
    viewCount: 100,
    likeCount: 0,
    commentCount: 0,
    postedAt: hoursAgo(2),
    metrics: [],
    ...overrides,
  };
}

function pcvRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "pcv1",
    caption: null,
    thumbnailUrl: null,
    postUrl: "https://t/pcv1",
    viewCount: 2_200_000,
    likeCount: 0,
    commentCount: 0,
    postedAt: hoursAgo(2),
    creator: {
      platform: "INSTAGRAM",
      username: "popular-creator",
      popularNicheId: "n1",
    },
    ...overrides,
  };
}

describe("getTrendingFeed (defect 1 — union ranking, not concatenation)", () => {
  it("ranks a high-view popular-creator pad row ABOVE a low-view primary row — the reported bug", async () => {
    // Exactly the reported scenario: a 102-view TrendVideo must not outrank
    // a 2.2M-view popular-creator pad row. Both posted at the same instant
    // so the only thing that can separate them is viewCount → trendScore.
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "low-view-primary", viewCount: 102, postedAt: hoursAgo(2) }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow({ id: "high-view-pad", viewCount: 2_200_000, postedAt: hoursAgo(2) }),
    ]);

    const feed = await getTrendingFeed({ limit: 10 });

    expect(feed).toHaveLength(2);
    // THE ASSERTION THAT MATTERS: order, not just membership.
    expect(feed[0].id).toBe("high-view-pad");
    expect(feed[0].source).toBe("PUBLIC_CREATOR");
    expect(feed[1].id).toBe("low-view-primary");
    expect(feed[0].trendScore).toBeGreaterThan(feed[1].trendScore);
  });

  it("still ranks a hot primary row above a stale pad row (order follows score both ways)", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "hot-primary", viewCount: 500_000, postedAt: hoursAgo(3) }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow({ id: "stale-pad", viewCount: 10_000, postedAt: hoursAgo(200) }),
    ]);

    const feed = await getTrendingFeed({ limit: 10 });
    expect(feed[0].id).toBe("hot-primary");
    expect(feed[1].id).toBe("stale-pad");
  });

  it("queries both pools unconditionally — union ranking needs the pad even when primary already meets `limit`", async () => {
    // Old (buggy) behaviour explicitly SKIPPED the fallback query once the
    // primary pool reached `limit`. That's exactly what let a low-view
    // primary row sit above an unseen high-view pad row: the pad was never
    // even fetched. The fix must always fetch both pools.
    const rows = Array.from({ length: 5 }, (_, i) =>
      trendVideoRow({ id: `tv${i}`, postUrl: `https://t/${i}`, viewCount: 100 + i }),
    );
    prismaMock.trendVideo.findMany.mockResolvedValue(rows);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow({ id: "should-be-considered", viewCount: 9_000_000 }),
    ]);

    const feed = await getTrendingFeed({ limit: 3 });
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalled();
    expect(feed[0].id).toBe("should-be-considered");
  });

  it("dedupes a postUrl that appears in both pools, keeping the primary copy", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "primary-copy", postUrl: "https://dup/1", viewCount: 1000 }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow({ id: "pad-copy", postUrl: "https://dup/1", viewCount: 1000 }),
    ]);

    const feed = await getTrendingFeed({ limit: 10 });
    expect(feed).toHaveLength(1);
    expect(feed[0].id).toBe("primary-copy");
    expect(feed[0].source).toBe("TREND_VIDEO");
  });

  it("caps videos per creator across the UNION, not just within the primary pool", async () => {
    // 5 videos from the same pad creator, all high-view — the per-creator
    // cap must still apply after merging, not just to primary rows.
    const padRows = Array.from({ length: 5 }, (_, i) =>
      pcvRow({
        id: `pad${i}`,
        postUrl: `https://t/pad${i}`,
        viewCount: 1_000_000 - i,
        creator: { platform: "INSTAGRAM", username: "same-creator", popularNicheId: "n1" },
      }),
    );
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue(padRows);

    const feed = await getTrendingFeed({ limit: 24 });
    expect(feed.length).toBeLessThanOrEqual(4); // MAX_VIDEOS_PER_CREATOR
  });

  it("returns an empty feed when both pools are empty", async () => {
    expect(await getTrendingFeed()).toEqual([]);
  });

  it("excludes dead-thumbnail rows from both queries", async () => {
    await getTrendingFeed();
    expect(prismaMock.trendVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
    expect(prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
  });

  it("annotates a primary row's trend direction from its metric timeseries", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({
        id: "rising",
        viewCount: 50_000,
        postedAt: hoursAgo(8),
        metrics: [
          { viewCount: 1_000, capturedAt: hoursAgo(3) },
          { viewCount: 5_000, capturedAt: hoursAgo(2) },
          { viewCount: 50_000, capturedAt: hoursAgo(1) },
        ],
      }),
    ]);
    const feed = await getTrendingFeed();
    expect(feed[0].direction).toBe("rising");
  });
});

describe("getTrendingFeed (defect 2 — postedAt, not scrape time)", () => {
  it("returns postedAt on every item (not a scrape timestamp)", async () => {
    const posted = hoursAgo(5);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "tv1", postedAt: posted }),
    ]);
    const feed = await getTrendingFeed();
    expect(feed[0].postedAt).toEqual(posted);
  });

  it("handles a null/missing postedAt without crashing, scoring it lowest rather than throwing", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "no-date", postedAt: null, viewCount: 999_999 }),
      trendVideoRow({ id: "has-date", postUrl: "https://t/2", postedAt: hoursAgo(1), viewCount: 100 }),
    ]);

    const feed = await getTrendingFeed();
    expect(feed).toHaveLength(2);
    const noDate = feed.find((f) => f.id === "no-date")!;
    const hasDate = feed.find((f) => f.id === "has-date")!;
    // Null postedAt must render as unknown (null), never coerced into a
    // bogus epoch date, and must not corrupt the ranking with NaN/Infinity.
    expect(noDate.postedAt).toBeNull();
    expect(noDate.trendScore).toBe(0);
    expect(Number.isFinite(noDate.trendScore)).toBe(true);
    // A real, recent date still outranks an unknown one even with fewer views.
    expect(hasDate.trendScore).toBeGreaterThan(noDate.trendScore);
  });

  it("treats an unparsable postedAt the same as null, not as an epoch date", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "garbage-date", postedAt: "not-a-date" as unknown as Date }),
    ]);
    const feed = await getTrendingFeed();
    expect(feed[0].postedAt).toBeNull();
    expect(Number.isFinite(feed[0].trendScore)).toBe(true);
  });
});
