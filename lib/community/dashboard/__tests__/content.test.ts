/**
 * Edge-case unit tests for the CONTENT / PLATFORM aggregations (visuals 13–15)
 * in `lib/community/dashboard/content.ts`.
 *
 * Invariants pinned:
 *  - topVideos are ordered by viewCount desc, capped at `topN`, route mediaUrl
 *    through the self-heal thumbnail proxy, and resolve creatorName from the
 *    passed-in identity list (no extra User query).
 *  - platformViews always emits ALL THREE platform slices (donut never has gaps);
 *    `pct` is 0 when the grand total is 0 (no NaN/divide-by-zero).
 *  - viewDistribution always emits every fixed bucket (≥0 count).
 *  - null views/likes/comments coalesce to 0.
 *
 * Edge cases: empty community, members with zero posts, all-null viewCounts, a
 * single member, posts with no postedAt (ISO fallback), a creator on multiple
 * platforms (donut split), and the bucket boundaries of the histogram.
 *
 * `prisma` and `proxiedThumbUrl` are mocked; the real content logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Deterministic proxy stub so thumbnail routing is observable.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import { aggregateContent } from "@/lib/community/dashboard/content";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

interface PostStub {
  id?: string;
  platform?: DashboardPlatform;
  mediaUrl?: string | null;
  caption?: string | null;
  viewCount?: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
  userId?: string;
  /** UnifiedVideo id; omit/undefined → no link (standalone), null → no link. */
  unifiedVideoId?: string | null;
}
function post(stub: PostStub) {
  return {
    platformPostId: stub.id ?? "pp-1",
    platform: stub.platform ?? "INSTAGRAM",
    mediaUrl: stub.mediaUrl ?? null,
    caption: stub.caption ?? null,
    viewCount: stub.viewCount ?? null,
    likeCount: stub.likeCount ?? null,
    commentCount: stub.commentCount ?? null,
    postedAt: stub.postedAt ?? null,
    connectedAccount: { userId: stub.userId ?? "creator-a" },
    unifiedVideoLink: stub.unifiedVideoId
      ? { unifiedVideoId: stub.unifiedVideoId }
      : null,
  };
}

const ALL_PLATFORMS: DashboardPlatform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE"];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("aggregateContent · empty community (no members)", () => {
  it("returns a zeroed-but-shaped bundle without querying", async () => {
    const data = await aggregateContent([], []);

    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(data.topVideos).toEqual([]);

    // Every platform slice present at 0 (donut renders an empty state, not gaps).
    expect(data.platformViews.map((s) => s.platform)).toEqual(ALL_PLATFORMS);
    for (const s of data.platformViews) {
      expect(s.views).toBe(0);
      expect(s.videos).toBe(0);
      expect(s.pct).toBe(0);
      expect(Number.isNaN(s.pct)).toBe(false);
    }
    // Every histogram bucket present at 0.
    expect(data.viewDistribution.length).toBeGreaterThan(0);
    for (const b of data.viewDistribution) expect(b.count).toBe(0);
  });
});

describe("aggregateContent · members with zero posts", () => {
  it("returns zeroed slices + buckets (no NaN) when members have no content", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const data = await aggregateContent(["a"], [{ creatorId: "a", name: "Alice" }]);
    expect(data.topVideos).toEqual([]);
    const totalViews = data.platformViews.reduce((s, x) => s + x.views, 0);
    expect(totalViews).toBe(0);
    for (const s of data.platformViews) expect(Number.isNaN(s.pct)).toBe(false);
  });
});

describe("aggregateContent · all-null viewCounts", () => {
  it("coalesces null views/likes/comments to 0 and never divides by zero", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "p1", platform: "TIKTOK", viewCount: null, likeCount: null, commentCount: null, userId: "a" }),
      post({ id: "p2", platform: "YOUTUBE", viewCount: null, userId: "a" }),
    ]);

    const data = await aggregateContent(["a"], [{ creatorId: "a", name: "Alice" }]);

    // top videos still listed, views coalesced to 0.
    expect(data.topVideos).toHaveLength(2);
    for (const v of data.topVideos) {
      expect(v.views).toBe(0);
      expect(v.likes).toBe(0);
      expect(v.comments).toBe(0);
    }
    // Platform slices: TIKTOK + YOUTUBE each have 1 video, 0 views; pct = 0 (no NaN).
    const byPlatform = Object.fromEntries(data.platformViews.map((s) => [s.platform, s]));
    expect(byPlatform["TIKTOK"].videos).toBe(1);
    expect(byPlatform["YOUTUBE"].videos).toBe(1);
    for (const s of data.platformViews) {
      expect(s.pct).toBe(0);
      expect(Number.isNaN(s.pct)).toBe(false);
    }
    // Both 0-view posts land in the "0" bucket.
    const zeroBucket = data.viewDistribution.find((b) => b.label === "0")!;
    expect(zeroBucket.count).toBe(2);
  });
});

describe("aggregateContent · single member, real data", () => {
  it("orders top videos by views desc, proxies thumbnails, attaches creator name", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "low", platform: "INSTAGRAM", mediaUrl: "https://cdn/low.jpg", viewCount: 100, likeCount: 5, commentCount: 1, postedAt: new Date("2026-01-02T00:00:00Z"), userId: "solo" }),
      post({ id: "high", platform: "TIKTOK", mediaUrl: "https://cdn/high.jpg", viewCount: 9000, likeCount: 800, commentCount: 50, postedAt: new Date("2026-01-05T00:00:00Z"), userId: "solo" }),
    ]);

    const data = await aggregateContent(["solo"], [{ creatorId: "solo", name: "Solo" }]);

    // High-view video first.
    expect(data.topVideos.map((v) => v.platformPostId)).toEqual(["high", "low"]);
    const high = data.topVideos[0];
    expect(high.views).toBe(9000);
    expect(high.creatorName).toBe("Solo");
    // mediaUrl routed through the proxy.
    expect(high.thumbnailUrl).toBe("proxied:https://cdn/high.jpg");
    expect(high.postedAt).toBe("2026-01-05T00:00:00.000Z");

    // Query scoped to connected accounts only, never a campaignId.
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["solo"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where).not.toHaveProperty("campaignId");
  });

  it("respects the topN cap", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "a", viewCount: 5, userId: "solo" }),
      post({ id: "b", viewCount: 4, userId: "solo" }),
      post({ id: "c", viewCount: 3, userId: "solo" }),
    ]);
    const data = await aggregateContent(["solo"], [{ creatorId: "solo", name: "Solo" }], 2);
    expect(data.topVideos.map((v) => v.platformPostId)).toEqual(["a", "b"]);
  });

  it("falls back to a null thumbnail and epoch ISO when mediaUrl/postedAt are null", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "x", mediaUrl: null, postedAt: null, viewCount: 10, userId: "solo" }),
    ]);
    const data = await aggregateContent(["solo"], [{ creatorId: "solo", name: "Solo" }]);
    const v = data.topVideos[0];
    expect(v.thumbnailUrl).toBeNull();
    // null postedAt → epoch ISO, a valid string (never "Invalid Date"/throw).
    expect(v.postedAt).toBe(new Date(0).toISOString());
  });

  it("leaves creatorName null when the member is missing from the identity list", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "x", viewCount: 10, userId: "ghost" }),
    ]);
    // identity list does NOT contain "ghost".
    const data = await aggregateContent(["ghost"], [{ creatorId: "other", name: "Other" }]);
    expect(data.topVideos[0].creatorName).toBeNull();
  });
});

describe("aggregateContent · cross-platform de-dup (top videos)", () => {
  it("collapses one UnifiedVideo's cross-platform copies into a single top-video slot (highest views kept)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", viewCount: 9000, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 3000, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "yt", platform: "YOUTUBE", viewCount: 1000, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "other", platform: "TIKTOK", viewCount: 500, userId: "solo", unifiedVideoId: "uv-2" }),
    ]);

    const data = await aggregateContent(["solo"], [{ creatorId: "solo", name: "Solo" }]);

    // uv-1's three copies collapse to its highest-view instance (tt, 9000);
    // uv-2 stands alone — so two top-video slots, not four.
    expect(data.topVideos.map((v) => v.platformPostId)).toEqual(["tt", "other"]);
    expect(data.topVideos[0].views).toBe(9000);

    // platformViews still counts EVERY post per-platform (no de-dup there).
    const byPlatform = Object.fromEntries(data.platformViews.map((s) => [s.platform, s]));
    expect(byPlatform["TIKTOK"].videos).toBe(2); // tt + other
    expect(byPlatform["INSTAGRAM"].videos).toBe(1); // ig
    expect(byPlatform["YOUTUBE"].videos).toBe(1); // yt
  });

  it("keeps posts with no UnifiedVideo link as separate top-video entries", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "a", viewCount: 50, userId: "solo", unifiedVideoId: null }),
      post({ id: "b", viewCount: 40, userId: "solo", unifiedVideoId: null }),
    ]);
    const data = await aggregateContent(["solo"], [{ creatorId: "solo", name: "Solo" }]);
    expect(data.topVideos.map((v) => v.platformPostId)).toEqual(["a", "b"]);
  });

  it("does NOT merge the same UnifiedVideo id across different creators", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "p-alice", viewCount: 100, userId: "alice", unifiedVideoId: "uv-x" }),
      post({ id: "p-bob", viewCount: 80, userId: "bob", unifiedVideoId: "uv-x" }),
    ]);
    const data = await aggregateContent(
      ["alice", "bob"],
      [
        { creatorId: "alice", name: "Alice" },
        { creatorId: "bob", name: "Bob" },
      ],
    );
    // Same uvId but different creators → key includes creatorId → NOT merged.
    expect(data.topVideos.map((v) => v.platformPostId).sort()).toEqual([
      "p-alice",
      "p-bob",
    ]);
  });
});

describe("aggregateContent · creator on multiple platforms (donut split)", () => {
  it("splits views + video counts by platform and computes pct of total", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 250, userId: "m1" }),
      post({ id: "tt", platform: "TIKTOK", viewCount: 250, userId: "m1" }),
      post({ id: "yt", platform: "YOUTUBE", viewCount: 500, userId: "m1" }),
    ]);

    const data = await aggregateContent(["m1"], [{ creatorId: "m1", name: "Multi" }]);

    const byPlatform = Object.fromEntries(data.platformViews.map((s) => [s.platform, s]));
    expect(byPlatform["INSTAGRAM"].views).toBe(250);
    expect(byPlatform["INSTAGRAM"].pct).toBe(25);
    expect(byPlatform["TIKTOK"].pct).toBe(25);
    expect(byPlatform["YOUTUBE"].views).toBe(500);
    expect(byPlatform["YOUTUBE"].pct).toBe(50);
    // pct sums to 100 with a clean split (no rounding drift here).
    expect(data.platformViews.reduce((s, x) => s + x.pct, 0)).toBe(100);
  });
});

describe("aggregateContent · view-distribution buckets", () => {
  it("places each post in exactly one bucket across the boundaries", async () => {
    // One post per bucket boundary edge.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "b0", viewCount: 0, userId: "a" }), // "0"
      post({ id: "b1", viewCount: 1, userId: "a" }), // "1–100"
      post({ id: "b2", viewCount: 100, userId: "a" }), // "100–1K"
      post({ id: "b3", viewCount: 1_000, userId: "a" }), // "1K–10K"
      post({ id: "b4", viewCount: 10_000, userId: "a" }), // "10K–100K"
      post({ id: "b5", viewCount: 100_000, userId: "a" }), // "100K–1M"
      post({ id: "b6", viewCount: 5_000_000, userId: "a" }), // "1M+"
    ]);

    const data = await aggregateContent(["a"], [{ creatorId: "a", name: "Alice" }]);

    const byLabel = Object.fromEntries(data.viewDistribution.map((b) => [b.label, b.count]));
    expect(byLabel["0"]).toBe(1);
    expect(byLabel["1–100"]).toBe(1);
    expect(byLabel["100–1K"]).toBe(1);
    expect(byLabel["1K–10K"]).toBe(1);
    expect(byLabel["10K–100K"]).toBe(1);
    expect(byLabel["100K–1M"]).toBe(1);
    expect(byLabel["1M+"]).toBe(1);
    // Every post landed in exactly one bucket (no double-count, none dropped).
    const total = data.viewDistribution.reduce((s, b) => s + b.count, 0);
    expect(total).toBe(7);
  });
});
