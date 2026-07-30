import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ─── OpenAI mock ────────────────────────────────────────────────────────────
const { embedTextMock, hasOpenAIKeyMock } = vi.hoisted(() => ({
  embedTextMock: vi.fn(),
  hasOpenAIKeyMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: embedTextMock,
  hasOpenAIKey: hasOpenAIKeyMock,
  EMBEDDING_DIMENSIONS: 1536,
}));

import {
  searchTrendVideos,
  getTrendingFeed,
  MissingOpenAIKeyError,
} from "@/lib/inspiration/search";

beforeEach(() => {
  vi.clearAllMocks();
  // Default the fallback to empty so primary-only tests don't need to worry
  // about it. Individual tests can override.
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
});

const fullVector = () => new Array(1536).fill(0.01);

describe("searchTrendVideos", () => {
  it("throws MissingOpenAIKeyError when no key is configured", async () => {
    hasOpenAIKeyMock.mockReturnValue(false);
    await expect(searchTrendVideos("hooks that work")).rejects.toBeInstanceOf(
      MissingOpenAIKeyError,
    );
  });

  it("returns an empty array for an empty query", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    const results = await searchTrendVideos("   ");
    expect(results).toEqual([]);
    expect(embedTextMock).not.toHaveBeenCalled();
  });

  it("ranks results by similarity (1 - cosine distance), highest first", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(fullVector());
    // DB already returns rows ordered by distance ASC — verify the mapping
    // converts distance → similarity correctly and preserves order.
    prismaMock.$queryRaw.mockResolvedValue([
      {
        id: "v1",
        nicheId: "n1",
        platform: "TIKTOK",
        creatorHandle: "alice",
        caption: "c1",
        hook: "h1",
        format: "POV hook",
        thumbnailUrl: null,
        postUrl: "https://t/1",
        viewCount: 1000,
        likeCount: 10,
        commentCount: 2,
        postedAt: new Date(),
        distance: 0.1,
      },
      {
        id: "v2",
        nicheId: "n1",
        platform: "INSTAGRAM",
        creatorHandle: "bob",
        caption: "c2",
        hook: "h2",
        format: "Storytime",
        thumbnailUrl: null,
        postUrl: "https://t/2",
        viewCount: 500,
        likeCount: 5,
        commentCount: 1,
        postedAt: new Date(),
        distance: 0.4,
      },
    ]);

    const results = await searchTrendVideos("storytime hooks");
    expect(results).toHaveLength(2);
    expect(results[0].id).toBe("v1");
    expect(results[0].similarity).toBeCloseTo(0.9, 5);
    expect(results[1].similarity).toBeCloseTo(0.6, 5);
    // Highest similarity must come first.
    expect(results[0].similarity).toBeGreaterThan(results[1].similarity);
  });

  it("clamps similarity into [0, 1] even for large cosine distances", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(fullVector());
    prismaMock.$queryRaw.mockResolvedValue([
      {
        id: "v3",
        nicheId: "n1",
        platform: "TIKTOK",
        creatorHandle: "x",
        caption: null,
        hook: null,
        format: null,
        thumbnailUrl: null,
        postUrl: "https://t/3",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
        distance: 1.8, // opposite vectors
      },
    ]);
    const results = await searchTrendVideos("anything");
    expect(results[0].similarity).toBe(0);
  });

  it("throws when embedding fails to return a valid vector", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(null);
    await expect(searchTrendVideos("query")).rejects.toThrow(/embed/i);
  });

  it("excludes rows with thumbnailDeadAt set — the raw SQL WHERE includes the dead-row filter", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(fullVector());
    prismaMock.$queryRaw.mockResolvedValue([]);

    await searchTrendVideos("anything");

    // $queryRaw is called with a Prisma.Sql template — `.sql` carries the
    // literal (placeholder'd) query text.
    const sqlArg = prismaMock.$queryRaw.mock.calls[0][0] as { sql: string };
    expect(sqlArg.sql).toContain(`"thumbnailDeadAt" IS NULL`);
  });
});

describe("getTrendingFeed", () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

  it("ranks videos by trendScore (velocity × recency), highest first", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "slow",
        nicheId: "n1",
        platform: "TIKTOK",
        creatorHandle: "slow",
        caption: null,
        hook: null,
        format: null,
        thumbnailUrl: null,
        postUrl: "https://t/slow",
        viewCount: 10_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: hoursAgo(48),
        metrics: [],
      },
      {
        id: "fast",
        nicheId: "n1",
        platform: "TIKTOK",
        creatorHandle: "fast",
        caption: null,
        hook: null,
        format: null,
        thumbnailUrl: null,
        postUrl: "https://t/fast",
        viewCount: 500_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: hoursAgo(5),
        metrics: [],
      },
    ]);

    const feed = await getTrendingFeed();
    // The fresh fast-mover must outrank the slow old video.
    expect(feed[0].id).toBe("fast");
    expect(feed[0].trendScore).toBeGreaterThan(feed[1].trendScore);
    expect(feed[0].velocity).toBeGreaterThan(0);
  });

  it("returns an empty feed when there are no videos AND no fallback", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    expect(await getTrendingFeed()).toEqual([]);
  });

  it("falls back to popular creator videos when TrendVideo is empty", async () => {
    // Primary corpus is empty — the worker hasn't indexed anything yet.
    prismaMock.trendVideo.findMany.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv1",
        caption: "Day in my life vlog",
        thumbnailUrl: null,
        postUrl: "https://t/pcv1",
        viewCount: 250_000,
        likeCount: 1_000,
        commentCount: 20,
        postedAt: hoursAgo(6),
        creator: {
          platform: "TIKTOK",
          username: "alice",
          popularNicheId: "n1",
        },
      },
      {
        id: "pcv2",
        caption: "Unboxing time",
        thumbnailUrl: null,
        postUrl: "https://t/pcv2",
        viewCount: 50_000,
        likeCount: 100,
        commentCount: 4,
        postedAt: hoursAgo(48),
        creator: {
          platform: "INSTAGRAM",
          username: "bob",
          popularNicheId: "n1",
        },
      },
    ]);

    const feed = await getTrendingFeed({ nicheId: "n1", limit: 4 });
    expect(feed).toHaveLength(2);
    // Every row in the fallback path is tagged so the UI can label them.
    expect(feed[0].source).toBe("PUBLIC_CREATOR");
    expect(feed[0].id).toBe("pcv1");
    expect(feed[0].creatorHandle).toBe("alice");

    // Niche scoping is forwarded to the fallback query.
    const fallbackArgs = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(fallbackArgs.where.creator).toMatchObject({
      isPopular: true,
      popularNicheId: "n1",
    });
  });

  it("pads — not replaces — TrendVideos with fallback rows", async () => {
    // One TrendVideo, but limit=3 — fallback should fill the remaining 2.
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "tv1",
        nicheId: "n1",
        platform: "TIKTOK",
        creatorHandle: "primary",
        caption: null,
        hook: null,
        format: null,
        thumbnailUrl: null,
        postUrl: "https://t/tv1",
        viewCount: 999_999,
        likeCount: 0,
        commentCount: 0,
        postedAt: hoursAgo(2),
        metrics: [],
      },
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv1",
        caption: null,
        thumbnailUrl: null,
        postUrl: "https://t/pcv1",
        viewCount: 100_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: hoursAgo(10),
        creator: {
          platform: "TIKTOK",
          username: "alice",
          popularNicheId: "n1",
        },
      },
      {
        id: "pcv2",
        caption: null,
        thumbnailUrl: null,
        postUrl: "https://t/pcv2",
        viewCount: 80_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: hoursAgo(20),
        creator: {
          platform: "INSTAGRAM",
          username: "bob",
          popularNicheId: "n1",
        },
      },
    ]);

    const feed = await getTrendingFeed({ limit: 3 });
    expect(feed).toHaveLength(3);
    // Primary stays first because it has way more views/recency.
    expect(feed[0].id).toBe("tv1");
    expect(feed[0].source).toBe("TREND_VIDEO");
    expect(feed[1].source).toBe("PUBLIC_CREATOR");
    expect(feed[2].source).toBe("PUBLIC_CREATOR");
  });

  it("skips the fallback query entirely when TrendVideo already filled the limit", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      id: `tv${i}`,
      nicheId: "n1",
      platform: "TIKTOK",
      creatorHandle: `c${i}`,
      caption: null,
      hook: null,
      format: null,
      thumbnailUrl: null,
      postUrl: `https://t/${i}`,
      viewCount: 100_000 + i,
      likeCount: 0,
      commentCount: 0,
      postedAt: hoursAgo(1 + i),
      metrics: [],
    }));
    prismaMock.trendVideo.findMany.mockResolvedValue(rows);

    const feed = await getTrendingFeed({ limit: 3 });
    expect(feed).toHaveLength(3);
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
  });

  it("excludes dead-thumbnail rows from both the primary trendVideo query and the fallback query", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);

    await getTrendingFeed();

    expect(prismaMock.trendVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
    expect(prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
  });

  it("annotates each item with a trend direction", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "rising",
        nicheId: "n1",
        platform: "INSTAGRAM",
        creatorHandle: "r",
        caption: null,
        hook: null,
        format: null,
        thumbnailUrl: null,
        postUrl: "https://t/r",
        viewCount: 50_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: hoursAgo(8),
        metrics: [
          { viewCount: 1_000, capturedAt: hoursAgo(3) },
          { viewCount: 5_000, capturedAt: hoursAgo(2) },
          { viewCount: 50_000, capturedAt: hoursAgo(1) },
        ],
      },
    ]);
    const feed = await getTrendingFeed();
    expect(feed[0].direction).toBe("rising");
  });
});

// ─── Popular-creator gate in the vector query (owner ruling 2026-07-29) ──────
// The Ask agent cited @arrockba and @dailymochibreakdown — hashtag-discovered
// TrendVideo rows belonging to nobody in the popular corpus — as inspiration.
// The fix is a WHERE clause, not a post-filter, so these tests assert on the
// SQL text `searchTrendVideos` actually hands Prisma.
describe("searchTrendVideos — popularCreatorsOnly gate", () => {
  beforeEach(() => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(fullVector());
    prismaMock.$queryRaw.mockResolvedValue([]);
  });

  /** The SQL text of the single $queryRaw call. */
  const capturedSql = (): string => prismaMock.$queryRaw.mock.calls[0][0].sql;

  it("adds NO popular-creator predicate by default (admin/debug search is unchanged)", async () => {
    await searchTrendVideos("hooks that work");
    expect(capturedSql()).not.toContain("PublicCreator");
  });

  it("adds the EXISTS semi-join when popularCreatorsOnly is set", async () => {
    await searchTrendVideos("hooks that work", { popularCreatorsOnly: true });
    const sql = capturedSql();
    expect(sql).toContain("EXISTS");
    expect(sql).toContain(`"PublicCreator"`);
    expect(sql).toContain(`pc."isPopular" = true`);
    // EXISTS, not a JOIN — a case-collision duplicate creator must not consume
    // two slots of the LIMIT for one video (same reasoning as the feed's gate).
    expect(sql).not.toContain("JOIN");
  });

  it("folds case AND whitespace on both sides, scoped by platform", async () => {
    await searchTrendVideos("hooks", { popularCreatorsOnly: true });
    const sql = capturedSql();
    expect(sql).toContain(`lower(btrim(pc."username"))`);
    expect(sql).toContain(`lower(btrim("TrendVideo"."creatorHandle"))`);
    expect(sql).toContain(`pc."platform" = "TrendVideo"."platform"`);
  });

  it("requires the popular creator to be attached to one of the campaigns when given", async () => {
    await searchTrendVideos("hooks", {
      popularCreatorsOnly: true,
      // A SET: the attachment sits on the MASTER campaign while the asking
      // creator owns a same-named replica (production-verified 2026-07-29).
      popularCampaignIds: ["camp_master", "camp_replica"],
    });
    const sql = capturedSql();
    expect(sql).toContain(`pc."popularCampaignId" IN (`);
    // Bound as parameters, never interpolated into the SQL text.
    expect(sql).not.toContain("camp_master");
    const values = prismaMock.$queryRaw.mock.calls[0][0].values;
    expect(values).toContain("camp_master");
    expect(values).toContain("camp_replica");
  });

  it("omits the campaign predicate for an EMPTY campaign set", async () => {
    await searchTrendVideos("hooks", {
      popularCreatorsOnly: true,
      popularCampaignIds: [],
    });
    expect(capturedSql()).not.toContain("popularCampaignId");
  });

  it("omits the campaign predicate when no campaign is given", async () => {
    await searchTrendVideos("hooks", { popularCreatorsOnly: true });
    expect(capturedSql()).not.toContain("popularCampaignId");
  });

  it("orders by our own viewCount when asked, instead of cosine distance", async () => {
    await searchTrendVideos("most popular videos", { orderBy: "viewCount" });
    const sql = capturedSql();
    expect(sql).toContain(`ORDER BY "viewCount" DESC`);
    expect(sql).not.toContain(`ORDER BY "distance" ASC`);
  });

  it("keeps distance ordering by default", async () => {
    await searchTrendVideos("hooks");
    expect(capturedSql()).toContain(`ORDER BY "distance" ASC`);
  });
});
