import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    trendVideo: { findMany: vi.fn() },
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

  it("returns an empty feed when there are no videos", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([]);
    expect(await getTrendingFeed()).toEqual([]);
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
