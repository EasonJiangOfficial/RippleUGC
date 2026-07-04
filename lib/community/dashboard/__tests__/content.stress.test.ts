/**
 * STRESS + correctness tests for the CONTENT/PLATFORM lane (visuals 13–15) —
 * `lib/community/dashboard/content.ts::aggregateContent`.
 *
 * Visuals:
 *  - (13) topVideos        — PlatformPost ordered by viewCount desc, CAPPED at
 *                            `topN`, thumbnail routed through `proxiedThumbUrl`,
 *                            creatorName resolved from the passed-in members.
 *  - (14) platformViews    — sum viewCount + count videos by platform, each
 *                            slice's `pct` of the grand total.
 *  - (15) viewDistribution — fixed log-ish buckets of viewCount.
 *
 * STRESS focus: thousands of posts → topVideos CAPS at exactly `topN`, returns
 * the GLOBALLY highest-view posts in strict desc order, the histogram buckets
 * every post exactly once, the platform donut reconciles to the grand total,
 * and the whole fold stays fast.
 *
 * `proxiedThumbUrl` is mocked to a deterministic marker so the cap/order
 * assertions don't depend on the allowlist's host logic.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Deterministic thumbnail proxy: `proxied:<url>` (null passthrough).
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import { aggregateContent } from "@/lib/community/dashboard/content";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

const PLATFORMS: readonly DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

interface PostStub {
  platformPostId: string;
  platform?: DashboardPlatform;
  mediaUrl?: string | null;
  caption?: string | null;
  viewCount?: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
  userId: string;
}

function post(s: PostStub) {
  return {
    id: s.platformPostId,
    platformPostId: s.platformPostId,
    platform: s.platform ?? "INSTAGRAM",
    mediaUrl: s.mediaUrl ?? null,
    caption: s.caption ?? null,
    viewCount: s.viewCount ?? null,
    likeCount: s.likeCount ?? null,
    commentCount: s.commentCount ?? null,
    postedAt: s.postedAt ?? null,
    connectedAccount: { userId: s.userId },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

// ─────────────────────────────── empty shape ──────────────────────────────

describe("aggregateContent · empty / zeroed shape", () => {
  it("no members → empty topVideos, every platform slice + bucket present at 0", async () => {
    const out = await aggregateContent([], []);
    expect(out.topVideos).toEqual([]);
    // All four platform slices present (donut renders an empty state, not gaps).
    expect(out.platformViews.map((s) => s.platform)).toEqual([...PLATFORMS]);
    for (const s of out.platformViews) {
      expect(s.views).toBe(0);
      expect(s.videos).toBe(0);
      expect(s.pct).toBe(0);
    }
    // Every histogram bucket present.
    expect(out.viewDistribution.length).toBeGreaterThanOrEqual(7);
    for (const b of out.viewDistribution) expect(b.count).toBe(0);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

// ────────────────────────────── correctness ───────────────────────────────

describe("aggregateContent · correctness (13–15)", () => {
  it("topVideos: desc by views, self-healing thumbnail, resolved creatorName", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ platformPostId: "p1", userId: "a", viewCount: 100, mediaUrl: "http://cdn/x.jpg", caption: "lo" }),
      post({ platformPostId: "p2", userId: "b", viewCount: 9000, mediaUrl: null, caption: "hi" }),
    ]);
    const members = [
      { creatorId: "a", name: "Alice" },
      { creatorId: "b", name: "Bob" },
    ];
    const out = await aggregateContent(["a", "b"], members, 12);
    expect(out.topVideos.map((v) => v.platformPostId)).toEqual(["p2", "p1"]);
    expect(out.topVideos[0].creatorName).toBe("Bob");
    expect(out.topVideos[0].thumbnailUrl).toBeNull(); // null mediaUrl → null
    expect(out.topVideos[1].thumbnailUrl).toBe("heal:PLATFORM_POST:p1");
    // postedAt is serialized to an ISO string.
    expect(typeof out.topVideos[0].postedAt).toBe("string");
  });

  it("platformViews: sums + counts by platform with pct of grand total", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ platformPostId: "i1", userId: "a", platform: "INSTAGRAM", viewCount: 600 }),
      post({ platformPostId: "t1", userId: "a", platform: "TIKTOK", viewCount: 300 }),
      post({ platformPostId: "y1", userId: "a", platform: "YOUTUBE", viewCount: 100 }),
    ]);
    const out = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }]);
    const byPlat = Object.fromEntries(out.platformViews.map((s) => [s.platform, s]));
    expect(byPlat.INSTAGRAM.views).toBe(600);
    expect(byPlat.INSTAGRAM.pct).toBe(60); // 600/1000
    expect(byPlat.TIKTOK.pct).toBe(30);
    expect(byPlat.YOUTUBE.pct).toBe(10);
    // pct sums to ~100 (rounding-tolerant).
    const pctSum = out.platformViews.reduce((s, x) => s + x.pct, 0);
    expect(pctSum).toBeGreaterThanOrEqual(99);
    expect(pctSum).toBeLessThanOrEqual(101);
  });

  it("viewDistribution buckets each post exactly once (boundaries inclusive-min)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ platformPostId: "z", userId: "a", viewCount: 0 }), // "0"
      post({ platformPostId: "a1", userId: "a", viewCount: 1 }), // "1–100"
      post({ platformPostId: "a2", userId: "a", viewCount: 100 }), // "100–1K"
      post({ platformPostId: "a3", userId: "a", viewCount: 1000 }), // "1K–10K"
      post({ platformPostId: "a4", userId: "a", viewCount: 2_000_000 }), // "1M+"
      post({ platformPostId: "a5", userId: "a", viewCount: null }), // null → 0 → "0"
    ]);
    const out = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }]);
    const byLabel = Object.fromEntries(out.viewDistribution.map((b) => [b.label, b.count]));
    expect(byLabel["0"]).toBe(2); // 0 + null
    expect(byLabel["1-100"]).toBe(1);
    expect(byLabel["100-1K"]).toBe(1);
    expect(byLabel["1K-10K"]).toBe(1);
    expect(byLabel["1M+"]).toBe(1);
    // Total bucketed === number of posts.
    const total = out.viewDistribution.reduce((s, b) => s + b.count, 0);
    expect(total).toBe(6);
  });
});

// ─────────────────────────────── STRESS ───────────────────────────────────

describe("aggregateContent · STRESS (600 members × 12,000 posts)", () => {
  it("topVideos CAPS at topN and returns the globally highest views in order", async () => {
    const POSTS = 12000;
    const TOP_N = 12;
    const memberIds = Array.from({ length: 600 }, (_, i) => `m-${i}`);
    const members = memberIds.map((id, i) => ({ creatorId: id, name: `M${i}` }));

    // Distinct, shuffled-ish view counts so the global top-N is well defined.
    const rows = [];
    let grandTotal = 0;
    for (let i = 0; i < POSTS; i++) {
      const views = (i * 7919) % 1_000_003; // pseudo-random, mostly distinct
      grandTotal += views;
      rows.push(
        post({
          platformPostId: `p-${i}`,
          userId: `m-${i % 600}`,
          platform: PLATFORMS[i % 3],
          viewCount: views,
          mediaUrl: i % 2 === 0 ? `http://cdn/${i}.jpg` : null,
        }),
      );
    }
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);

    const t0 = performance.now();
    const out = await aggregateContent(memberIds, members, TOP_N);
    const ms = performance.now() - t0;

    // 1) CAP: exactly topN videos, never more.
    expect(out.topVideos).toHaveLength(TOP_N);

    // 2) Strict desc order.
    for (let i = 1; i < out.topVideos.length; i++) {
      expect(out.topVideos[i - 1].views).toBeGreaterThanOrEqual(out.topVideos[i].views);
    }

    // 3) They are the GLOBAL top-N: the smallest returned view count is >= the
    //    (topN+1)-th highest across the full set.
    const allViewsDesc = rows
      .map((r) => r.viewCount ?? 0)
      .sort((x, y) => y - x);
    const cutoff = allViewsDesc[TOP_N - 1];
    expect(out.topVideos[out.topVideos.length - 1].views).toBe(cutoff);
    expect(out.topVideos[0].views).toBe(allViewsDesc[0]);

    // 4) Platform donut reconciles to the grand total across all 12k posts.
    const donutTotal = out.platformViews.reduce((s, x) => s + x.views, 0);
    expect(donutTotal).toBe(grandTotal);
    const videoCount = out.platformViews.reduce((s, x) => s + x.videos, 0);
    expect(videoCount).toBe(POSTS);

    // 5) Histogram buckets every post exactly once.
    const bucketed = out.viewDistribution.reduce((s, b) => s + b.count, 0);
    expect(bucketed).toBe(POSTS);

    expect(ms).toBeLessThan(2000);
  });

  it("topN larger than the dataset returns all posts (no over-pad, no crash)", async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      post({ platformPostId: `p-${i}`, userId: "a", viewCount: i * 10 }),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    const out = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }], 100);
    expect(out.topVideos).toHaveLength(5);
    expect(out.topVideos[0].views).toBe(40); // highest first
  });

  it("topN of 0 returns no videos but still builds the donut + histogram", async () => {
    const rows = Array.from({ length: 50 }, (_, i) =>
      post({ platformPostId: `p-${i}`, userId: "a", viewCount: 1000, platform: PLATFORMS[i % 3] }),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    const out = await aggregateContent(["a"], [{ creatorId: "a", name: "A" }], 0);
    expect(out.topVideos).toHaveLength(0);
    const total = out.platformViews.reduce((s, x) => s + x.views, 0);
    expect(total).toBe(50_000);
  });
});
