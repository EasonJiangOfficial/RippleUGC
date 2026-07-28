/**
 * Regression test for the Lane A cross-source duplicate finding surfaced
 * during review of feat/trending-from-popular-creators-only.
 *
 * `lib/inspiration/ingest.ts`'s Lane A ("popular creators' own videos")
 * promotes a `PublicCreatorVideo` row into a new/upserted `TrendVideo` row,
 * copying `postUrl` verbatim (see `discoverFromPopularCreators` +
 * `upsertTrendVideo`). The ORIGINAL `PublicCreatorVideo` row is never
 * deleted, so the same real-world video now exists as two distinct DB rows
 * that share one `postUrl`.
 *
 * `lib/inspiration/trending-feed.ts`'s `getTrendingFeed` already guards this
 * for the Inspiration page's "Trending Now" section (dedupes on `postUrl`,
 * primary/TrendVideo wins). `lib/inspiration/videos-list.ts` — which powers
 * the campaign planner's reference-video picker
 * (components/posts/InspirationPickerPanel.tsx via
 * GET /api/inspiration/videos) — merges the SAME two tables for its "All"
 * and "Trending" tabs but had no equivalent guard, so a promoted video
 * rendered TWICE in the planner: once as its TREND_VIDEO copy, once as the
 * original PUBLIC_CREATOR_VIDEO row.
 *
 * These tests fail (two items, not one) without `dedupePromotedPad` wired
 * into `listRecent` ("all" tab) and `listTrending` ("trend" tab).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { listInspirationVideos } from "@/lib/inspiration/videos-list";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([{ id: "__gate-open__" }]);
});

const iso = (s: string) => new Date(s);
const SHARED_POST_URL = "https://www.tiktok.com/@popularcreator/video/12345";

/** The TrendVideo row Lane A promotion writes — same postUrl as the PCV row. */
function promotedTrendRow(createdAt: Date) {
  return {
    id: "trend-promoted",
    caption: "promoted",
    thumbnailUrl: "https://cdn/t.jpg",
    mediaUrl: "https://cdn/t.mp4",
    platform: "TIKTOK",
    createdAt,
    postedAt: createdAt,
    viewCount: 500_000,
    likeCount: 10_000,
    creatorHandle: "popularcreator",
    postUrl: SHARED_POST_URL,
  };
}

/** The ORIGINAL PublicCreatorVideo row Lane A read from (never deleted). */
function originalPcvRow(createdAt: Date) {
  return {
    id: "pcv-original",
    caption: "promoted",
    thumbnailUrl: "https://cdn/p.jpg",
    mediaUrl: "https://cdn/p.mp4",
    createdAt,
    postedAt: createdAt,
    viewCount: 500_000,
    likeCount: 10_000,
    creator: { platform: "TIKTOK", username: "popularcreator" },
    postUrl: SHARED_POST_URL,
  };
}

describe("Lane A promotion dedupe — 'All' tab (listRecent)", () => {
  it("renders a Lane-A-promoted video ONCE, not twice, keeping the TrendVideo copy", async () => {
    const createdAt = iso("2026-07-26T00:00:00.000Z");
    prismaMock.trendVideo.findMany.mockResolvedValue([promotedTrendRow(createdAt)]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([originalPcvRow(createdAt)]);

    const page = await listInspirationVideos({ limit: 10, type: "all" });

    expect(page.items).toHaveLength(1);
    expect(page.items[0].type).toBe("TREND_VIDEO");
    expect(page.items[0].id).toBe("trend-promoted");
  });

  it("does not dedupe two DIFFERENT videos that merely share a createdAt", async () => {
    // Sanity check the guard is keyed on postUrl, not accidentally dropping
    // unrelated rows.
    const createdAt = iso("2026-07-26T00:00:00.000Z");
    prismaMock.trendVideo.findMany.mockResolvedValue([
      { ...promotedTrendRow(createdAt), postUrl: "https://www.tiktok.com/@a/video/1" },
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      { ...originalPcvRow(createdAt), id: "pcv-unrelated", postUrl: "https://www.tiktok.com/@b/video/2" },
    ]);

    const page = await listInspirationVideos({ limit: 10, type: "all" });
    expect(page.items).toHaveLength(2);
  });
});

describe("Lane A promotion dedupe — 'Trending' tab (listTrending)", () => {
  it("renders a Lane-A-promoted video ONCE, not twice, keeping the TrendVideo copy", async () => {
    const createdAt = iso("2026-07-26T00:00:00.000Z");
    prismaMock.trendVideo.findMany.mockResolvedValue([promotedTrendRow(createdAt)]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([originalPcvRow(createdAt)]);

    const page = await listInspirationVideos({ limit: 10, type: "trend" });

    expect(page.items).toHaveLength(1);
    expect(page.items[0].type).toBe("TREND_VIDEO");
    expect(page.items[0].id).toBe("trend-promoted");
  });
});
