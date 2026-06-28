/**
 * Edge-case unit tests for the CONTENT / PLATFORM aggregations (visuals 13–15)
 * in `lib/community/dashboard/content.ts`.
 *
 * Invariants pinned:
 *  - topVideos are ordered by viewCount desc, capped at `topN`, route mediaUrl
 *    through the self-heal thumbnail proxy, and resolve creatorName from the
 *    passed-in identity list (no extra User query).
 *  - platformViews always emits ALL FOUR platform slices — IG/TT/YT/FB (donut
 *    never has gaps); `pct` is 0 when the grand total is 0 (no NaN).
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

// Deterministic stub so thumbnail routing is observable. Top videos now route
// PlatformPost thumbnails through the SELF-HEALING url (id + type), not the
// byte-forward proxy.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
}));

import {
  aggregateContent,
  aggregateTopVideos,
} from "@/lib/community/dashboard/content";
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
    // The PlatformPost PK — keys the self-heal thumbnail url. Distinct column
    // from platformPostId (the provider's id) in prod; the stub reuses one id.
    id: stub.id ?? "pp-1",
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

const ALL_PLATFORMS: DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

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
    // mediaUrl routed through the self-heal url (keyed by post id + type).
    expect(high.thumbnailUrl).toBe("heal:PLATFORM_POST:high");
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

describe("aggregateContent · videos-per-platform COUNT (brand tile)", () => {
  it("emits all four platform slices with a per-platform de-duped count", async () => {
    const data = await aggregateContent([], []);
    // Empty → every platform present at 0, combined total 0 (no gaps/NaN).
    expect(data.platformVideos.map((s) => s.platform)).toEqual(ALL_PLATFORMS);
    for (const s of data.platformVideos) {
      expect(s.videos).toBe(0);
      expect(s.pct).toBe(0);
      expect(Number.isNaN(s.pct)).toBe(false);
    }
    expect(data.totalVideosDeduped).toBe(0);
  });

  it("counts standalone posts per platform and a matching combined total", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "ig1", platform: "INSTAGRAM", viewCount: 10, userId: "a" }),
      post({ id: "ig2", platform: "INSTAGRAM", viewCount: 20, userId: "a" }),
      post({ id: "tt1", platform: "TIKTOK", viewCount: 30, userId: "a" }),
    ]);
    const data = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }]);
    const byPlatform = Object.fromEntries(
      data.platformVideos.map((s) => [s.platform, s.videos]),
    );
    expect(byPlatform["INSTAGRAM"]).toBe(2);
    expect(byPlatform["TIKTOK"]).toBe(1);
    expect(byPlatform["YOUTUBE"]).toBe(0);
    // No cross-platform UnifiedVideo here → combined === per-platform sum.
    expect(data.totalVideosDeduped).toBe(3);
  });

  it("de-dupes ONE cross-posted UnifiedVideo to a single combined video (per-platform stays split)", async () => {
    // uv-1 posted to IG + TikTok + YouTube → 3 per-platform rows, but ONE
    // combined video. uv-2 standalone on TikTok adds one more.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 100, userId: "a", unifiedVideoId: "uv-1" }),
      post({ id: "tt", platform: "TIKTOK", viewCount: 200, userId: "a", unifiedVideoId: "uv-1" }),
      post({ id: "yt", platform: "YOUTUBE", viewCount: 300, userId: "a", unifiedVideoId: "uv-1" }),
      post({ id: "tt2", platform: "TIKTOK", viewCount: 50, userId: "a", unifiedVideoId: "uv-2" }),
    ]);
    const data = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }]);
    const byPlatform = Object.fromEntries(
      data.platformVideos.map((s) => [s.platform, s.videos]),
    );
    // Per-platform: IG 1, TikTok 2 (uv-1 + uv-2), YouTube 1.
    expect(byPlatform["INSTAGRAM"]).toBe(1);
    expect(byPlatform["TIKTOK"]).toBe(2);
    expect(byPlatform["YOUTUBE"]).toBe(1);
    // Combined de-duped: uv-1 (1) + uv-2 (1) = 2, NOT 4.
    expect(data.totalVideosDeduped).toBe(2);
  });

  it("de-dupes a UnifiedVideo re-posted twice to the SAME platform (counts once there)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "ig-a", platform: "INSTAGRAM", viewCount: 10, userId: "a", unifiedVideoId: "uv-1" }),
      post({ id: "ig-b", platform: "INSTAGRAM", viewCount: 20, userId: "a", unifiedVideoId: "uv-1" }),
    ]);
    const data = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }]);
    const ig = data.platformVideos.find((s) => s.platform === "INSTAGRAM")!;
    expect(ig.videos).toBe(1); // same uv on same platform → counted once
    expect(data.totalVideosDeduped).toBe(1);
  });
});

describe("aggregateContent vs aggregateTopVideos · shared deterministic order", () => {
  const EXPECTED_ORDER_BY = [
    { viewCount: "desc" },
    { postedAt: "desc" },
    { id: "asc" },
  ];

  it("aggregateContent reads with the SAME deterministic orderBy as the paginated path", async () => {
    // BUG-1 guard: without this orderBy the initial baked grid and the first
    // paginated "Show more" page could pick different representatives + order
    // tied-view cross-posts differently (Postgres physical order is unstable).
    await aggregateContent(
      ["solo"],
      [{ creatorId: "solo", name: "Solo" }],
      12,
      "brand-z",
    );
    const orderBy = mockPrisma.platformPost.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual(EXPECTED_ORDER_BY);
  });

  it("both paths request the identical orderBy (the shared constant can't drift)", async () => {
    await aggregateContent(
      ["solo"],
      [{ creatorId: "solo", name: "Solo" }],
      12,
      "brand-z",
    );
    const contentOrderBy =
      mockPrisma.platformPost.findMany.mock.calls[0][0].orderBy;

    vi.clearAllMocks();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    await aggregateTopVideos(
      ["solo"],
      [{ creatorId: "solo", name: "Solo" }],
      { range: "all" },
      "brand-z",
    );
    const topOrderBy =
      mockPrisma.platformPost.findMany.mock.calls[0][0].orderBy;

    // Same constant on both queries → the representative pick + page-1 order
    // are reproducible and identical for the same data.
    expect(contentOrderBy).toEqual(EXPECTED_ORDER_BY);
    expect(topOrderBy).toEqual(contentOrderBy);
  });

  it("pick the SAME representative + order for tied-view cross-platform copies", async () => {
    // Two UnifiedVideos, each cross-posted to two platforms, EVERY copy tied on
    // 1000 views. Whichever copy the de-dup keeps depends solely on input order
    // (it replaces only on STRICTLY greater views), so feeding both paths the
    // deterministic order must yield the same representative + the same ranking.
    const rows = [
      // uv-1: TikTok (Mar) vs Instagram (Jan) — postedAt desc keeps TikTok.
      post({ id: "uv1-tt", platform: "TIKTOK", viewCount: 1000, postedAt: new Date("2026-03-01T00:00:00Z"), userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "uv1-ig", platform: "INSTAGRAM", viewCount: 1000, postedAt: new Date("2026-01-01T00:00:00Z"), userId: "solo", unifiedVideoId: "uv-1" }),
      // uv-2: YouTube (Feb) vs Instagram (Jan) — postedAt desc keeps YouTube.
      post({ id: "uv2-yt", platform: "YOUTUBE", viewCount: 1000, postedAt: new Date("2026-02-01T00:00:00Z"), userId: "solo", unifiedVideoId: "uv-2" }),
      post({ id: "uv2-ig", platform: "INSTAGRAM", viewCount: 1000, postedAt: new Date("2026-01-15T00:00:00Z"), userId: "solo", unifiedVideoId: "uv-2" }),
    ];
    // The shared orderBy fixes the physical order both paths receive from the DB.
    const orderedByContract = [...rows].sort((a, b) => {
      const at = a.postedAt!.getTime();
      const bt = b.postedAt!.getTime();
      if (bt !== at) return bt - at; // postedAt desc (views all equal)
      return a.platformPostId < b.platformPostId ? -1 : 1;
    });

    mockPrisma.platformPost.findMany.mockResolvedValue(orderedByContract);
    const content = await aggregateContent(
      ["solo"],
      [{ creatorId: "solo", name: "Solo" }],
      12,
      "brand-z",
    );

    vi.clearAllMocks();
    mockPrisma.platformPost.findMany.mockResolvedValue(orderedByContract);
    const paged = await aggregateTopVideos(
      ["solo"],
      [{ creatorId: "solo", name: "Solo" }],
      { range: "all", offset: 0, limit: 12 },
      "brand-z",
    );

    const contentIds = content.topVideos.map((v) => v.platformPostId);
    const pagedIds = paged.videos.map((v) => v.platformPostId);
    // uv-1 → tt (Mar), uv-2 → yt (Feb): same representatives, same order.
    expect(contentIds).toEqual(["uv1-tt", "uv2-yt"]);
    expect(pagedIds).toEqual(contentIds);
  });
});

describe("aggregateContent · FACEBOOK is a first-class platform", () => {
  it("lands a Facebook post's views in the platform donut, video counts and top videos", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "fb", platform: "FACEBOOK", viewCount: 600, userId: "m1" }),
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 400, userId: "m1" }),
    ]);

    const data = await aggregateContent(["m1"], [{ creatorId: "m1", name: "Fb" }]);

    // Hand-checked donut split: 600 FB / 400 IG of 1000 total → 60% / 40%.
    const byPlatform = Object.fromEntries(
      data.platformViews.map((s) => [s.platform, s]),
    );
    expect(byPlatform["FACEBOOK"].views).toBe(600);
    expect(byPlatform["FACEBOOK"].videos).toBe(1);
    expect(byPlatform["FACEBOOK"].pct).toBe(60);
    expect(byPlatform["INSTAGRAM"].pct).toBe(40);
    expect(data.platformViews.reduce((s, x) => s + x.pct, 0)).toBe(100);

    // Videos-count tile: FB slice carries its post; combined total counts it.
    const videosByPlatform = Object.fromEntries(
      data.platformVideos.map((s) => [s.platform, s.videos]),
    );
    expect(videosByPlatform["FACEBOOK"]).toBe(1);
    expect(data.totalVideosDeduped).toBe(2);

    // Top videos: the FB post ranks first and keeps its FACEBOOK platform
    // discriminator (the icon switches key off it).
    expect(data.topVideos[0].platformPostId).toBe("fb");
    expect(data.topVideos[0].platform).toBe("FACEBOOK");
  });

  it("keeps the FACEBOOK slice present-but-zero for an FB-less roster (donut hides it by value)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 100, userId: "m1" }),
    ]);
    const data = await aggregateContent(["m1"], [{ creatorId: "m1", name: "A" }]);
    const fb = data.platformViews.find((s) => s.platform === "FACEBOOK")!;
    expect(fb.views).toBe(0);
    expect(fb.videos).toBe(0);
    expect(fb.pct).toBe(0); // ContentSection filters zero-view slices out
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
    expect(byLabel["1-100"]).toBe(1);
    expect(byLabel["100-1K"]).toBe(1);
    expect(byLabel["1K-10K"]).toBe(1);
    expect(byLabel["10K-100K"]).toBe(1);
    expect(byLabel["100K-1M"]).toBe(1);
    expect(byLabel["1M+"]).toBe(1);
    // Every post landed in exactly one bucket (no double-count, none dropped).
    const total = data.viewDistribution.reduce((s, b) => s + b.count, 0);
    expect(total).toBe(7);
  });
});
