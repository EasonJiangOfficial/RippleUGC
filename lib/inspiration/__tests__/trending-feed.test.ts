import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── Popular-creator gate ───────────────────────────────────────────────────
// The TrendVideo pool is now admitted by an id prefilter that semi-joins
// creatorHandle back onto PublicCreator (owner ruling, 2026-07-26 — Trending
// shows popular creators ONLY). Its SQL is covered directly by
// trending-creator-filter.test.ts; here it is mocked so these tests stay about
// ranking. `mockTrendPool` below keeps the gate and the row mock in sync.
const { popularIdsMock } = vi.hoisted(() => ({ popularIdsMock: vi.fn() }));
vi.mock("@/lib/inspiration/trending-creator-filter", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/trending-creator-filter")
  >("@/lib/inspiration/trending-creator-filter");
  return { ...actual, selectPopularCreatorTrendVideoIds: popularIdsMock };
});

import { getTrendingFeed } from "@/lib/inspiration/trending-feed";

beforeEach(() => {
  vi.clearAllMocks();
  mockTrendPool([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  popularIdsMock.mockResolvedValue([]);
});

/**
 * Stage a TrendVideo candidate pool whose creators ALL pass the popularity
 * gate — i.e. exactly what the DB returns for rows the gate admitted. Every
 * pre-existing ranking test uses this, so none of them silently depend on the
 * gate being absent.
 */
function mockTrendPool(rows: Array<{ id: string } & Record<string, unknown>>) {
  popularIdsMock.mockResolvedValue(rows.map((r) => r.id));
  prismaMock.trendVideo.findMany.mockResolvedValue(rows);
}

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
    mockTrendPool([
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
    mockTrendPool([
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
    mockTrendPool(rows);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow({ id: "should-be-considered", viewCount: 9_000_000 }),
    ]);

    const feed = await getTrendingFeed({ limit: 3 });
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalled();
    expect(feed[0].id).toBe("should-be-considered");
  });

  it("dedupes a postUrl that appears in both pools, keeping the primary copy", async () => {
    mockTrendPool([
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
    // Stage a pool so the TrendVideo query actually runs — with an empty
    // popularity gate the feed short-circuits it away entirely (see the
    // "skips the TrendVideo query" test below).
    mockTrendPool([trendVideoRow()]);
    await getTrendingFeed();
    expect(prismaMock.trendVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
    expect(prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
  });

  it("annotates a primary row's trend direction from its metric timeseries", async () => {
    mockTrendPool([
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
    mockTrendPool([
      trendVideoRow({ id: "tv1", postedAt: posted }),
    ]);
    const feed = await getTrendingFeed();
    expect(feed[0].postedAt).toEqual(posted);
  });

  it("handles a null/missing postedAt without crashing, scoring it lowest rather than throwing", async () => {
    mockTrendPool([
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
    mockTrendPool([
      trendVideoRow({ id: "garbage-date", postedAt: "not-a-date" as unknown as Date }),
    ]);
    const feed = await getTrendingFeed();
    expect(feed[0].postedAt).toBeNull();
    expect(Number.isFinite(feed[0].trendScore)).toBe(true);
  });
});

describe("getTrendingFeed (owner ruling — popular creators ONLY)", () => {
  it("shows no TrendVideo row whose creator is not popular", async () => {
    // The reported bug: F1, Sky News, Bleacher Report and BBNaija are real
    // TrendVideo rows — hashtag/keyword discovery returns whatever account is
    // winning the tag, and a media brand trivially clears any view bar. The
    // gate admits nothing, so none of them reach the feed no matter how many
    // views they have.
    popularIdsMock.mockResolvedValue([]);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({ id: "f1", creatorHandle: "f1", viewCount: 141_564 }),
      trendVideoRow({
        id: "skynews",
        creatorHandle: "skynews",
        postUrl: "https://t/sky",
        viewCount: 117_630,
      }),
    ]);

    const feed = await getTrendingFeed({ limit: 24 });
    expect(feed).toEqual([]);
  });

  it("keeps only the gated ids when the pool is mixed", async () => {
    // The DB can only return what the `id IN (...)` clause asked for, so the
    // realistic mixed case is: the gate admits one of two candidates.
    popularIdsMock.mockResolvedValue(["popular-row"]);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendVideoRow({
        id: "popular-row",
        creatorHandle: "rence",
        viewCount: 4_500_000,
      }),
    ]);

    const feed = await getTrendingFeed({ limit: 24 });
    expect(feed.map((f) => f.id)).toEqual(["popular-row"]);
  });

  it("passes the gate the SAME recency window, niche and pool cap as the row query", async () => {
    mockTrendPool([trendVideoRow()]);
    await getTrendingFeed({ nicheId: "niche-7", recencyDays: 7 });

    const gateArg = popularIdsMock.mock.calls[0][0];
    expect(gateArg.nicheId).toBe("niche-7");
    expect(gateArg.limit).toBe(300); // CANDIDATE_POOL
    // ±1 min of tolerance — `since` is computed from Date.now() twice.
    const expectedSince = Date.now() - 7 * 24 * 60 * 60 * 1000;
    expect(Math.abs(gateArg.since.getTime() - expectedSince)).toBeLessThan(60_000);

    const rowWhere = prismaMock.trendVideo.findMany.mock.calls[0][0].where;
    expect(rowWhere.nicheId).toBe("niche-7");
    expect(rowWhere.id).toEqual({ in: ["tv1"] });
  });

  it("skips the TrendVideo query entirely when the gate admits nothing", async () => {
    // Currently the common case in production: inside the feed's 7/14/30-day
    // windows, ZERO TrendVideo rows are from popular creators.
    popularIdsMock.mockResolvedValue([]);
    await getTrendingFeed();
    expect(prismaMock.trendVideo.findMany).not.toHaveBeenCalled();
  });

  it("still serves a full feed from popular creators' own videos when the gate admits no TrendVideo row", async () => {
    // The section must NOT go empty just because the primary corpus is all
    // non-popular — the PublicCreatorVideo pool carries it (791 videos in the
    // last 7 days in production).
    popularIdsMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) =>
        pcvRow({
          id: `pad${i}`,
          postUrl: `https://t/pad${i}`,
          viewCount: 1_000_000 - i,
          creator: {
            platform: "INSTAGRAM",
            username: `creator${i}`,
            popularNicheId: "n1",
          },
        }),
      ),
    );

    const feed = await getTrendingFeed({ limit: 24 });
    expect(feed).toHaveLength(12);
    expect(feed.every((f) => f.source === "PUBLIC_CREATOR")).toBe(true);
  });

  it("requires the pad pool to be popular-only at the DB boundary", async () => {
    await getTrendingFeed();
    expect(
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where.creator,
    ).toMatchObject({ isPopular: true });
  });
});
