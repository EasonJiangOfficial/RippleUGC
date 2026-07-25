/**
 * Tests for `listPopularCreators`'s recency-window fallback.
 *
 * Bug fixed here: the recency window (POPULAR_VIDEO_RECENCY_DAYS = 30) filtered
 * both the card's `videoCount` AND its top-video previews, so a creator with a
 * rich all-time back catalog but nothing posted in the last 30 days rendered as
 * a broken-looking empty shell (0 videos, no thumbnails) — even though
 * scraping was healthy and the creator simply hadn't posted recently.
 *
 * Fix: when the recency window yields zero videos for a creator, fall back to
 * that creator's all-time top 3 (by viewCount) + all-time count, flagged via
 * `recencyFallback` so the UI can add a small staleness signal. The fallback
 * data for every empty-window creator on the page is fetched in ONE batched
 * `publicCreatorVideo.findMany` — never one query per creator — so a page full
 * of dormant creators doesn't turn into an N+1.
 *
 * Prisma is fully mocked; we exercise the service in isolation, following the
 * house pattern in videos-list-edge-cases.test.ts (hoisted prismaMock,
 * asserted directly rather than through the mocked module import).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { listPopularCreators } from "@/lib/inspiration/popular-creators";

interface CreatorFixture {
  id: string;
  platform?: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username?: string;
  displayName?: string | null;
  profilePicUrl?: string | null;
  followerCount?: number | null;
  popularNicheId?: string | null;
  popularRank?: number;
  _count: { videos: number };
  videos: Array<{
    id: string;
    thumbnailUrl: string | null;
    postUrl: string;
    viewCount: number;
    likeCount: number;
  }>;
}

function creator(over: CreatorFixture): CreatorFixture & Record<string, unknown> {
  return {
    platform: "INSTAGRAM",
    username: `user-${over.id}`,
    displayName: null,
    profilePicUrl: null,
    followerCount: 1000,
    popularNicheId: null,
    popularRank: 0,
    ...over,
  };
}

function video(id: string, creatorId: string, viewCount: number) {
  return {
    id,
    creatorId,
    thumbnailUrl: `https://cdn.example.com/${id}.jpg`,
    postUrl: `https://example.com/p/${id}`,
    viewCount,
    likeCount: Math.floor(viewCount / 10),
  };
}

/** All-time videos, keyed by creatorId, that the fallback query should see. */
let allTimeVideosByCreator: Map<string, ReturnType<typeof video>[]>;

beforeEach(() => {
  vi.clearAllMocks();
  allTimeVideosByCreator = new Map();

  prismaMock.publicCreatorVideo.findMany.mockImplementation(
    async ({ where }: { where: { creatorId: { in: string[] } } }) => {
      const ids = where.creatorId.in;
      const rows = ids.flatMap((id) => allTimeVideosByCreator.get(id) ?? []);
      // Real Prisma call is `orderBy: { viewCount: "desc" }` — mimic that so
      // the per-creator grouping-in-JS under test sees rank-ordered input.
      return [...rows].sort((a, b) => b.viewCount - a.viewCount);
    },
  );
});

describe("listPopularCreators — dead-thumbnail exclusion (2026-07-24)", () => {
  it("the recency-window nested videos query excludes rows with thumbnailDeadAt set", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "a", _count: { videos: 2 }, videos: [video("v1", "a", 500)] }),
    ]);

    await listPopularCreators();

    const call = prismaMock.publicCreator.findMany.mock.calls[0][0];
    expect(call.include.videos.where).toMatchObject({ thumbnailDeadAt: null });
    expect(call.include._count.select.videos.where).toMatchObject({
      thumbnailDeadAt: null,
    });
  });
});

describe("listPopularCreators — recency-window fallback", () => {
  it("window-hit: unchanged behavior, no fallback query issued", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({
        id: "a",
        _count: { videos: 2 },
        videos: [video("v1", "a", 500), video("v2", "a", 300)],
      }),
    ]);

    const result = await listPopularCreators();

    expect(result).toHaveLength(1);
    expect(result[0].videoCount).toBe(2);
    expect(result[0].recencyFallback).toBe(false);
    expect(result[0].topVideos.map((v) => v.id)).toEqual(["v1", "v2"]);
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
  });

  it("window-empty: falls back to all-time top 3 + all-time count", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "b", _count: { videos: 0 }, videos: [] }),
    ]);
    allTimeVideosByCreator.set("b", [
      video("v1", "b", 900),
      video("v2", "b", 800),
      video("v3", "b", 700),
      video("v4", "b", 100),
      video("v5", "b", 50),
    ]);

    const result = await listPopularCreators();

    expect(result[0].recencyFallback).toBe(true);
    expect(result[0].videoCount).toBe(5); // all-time count, not window count
    expect(result[0].topVideos.map((v) => v.id)).toEqual(["v1", "v2", "v3"]);
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { creatorId: { in: ["b"] }, thumbnailDeadAt: null },
      }),
    );
  });

  it("mixed list: batches every empty-window creator into a SINGLE query, leaves window hits alone", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({
        id: "hit",
        _count: { videos: 1 },
        videos: [video("h1", "hit", 200)],
      }),
      creator({ id: "empty1", _count: { videos: 0 }, videos: [] }),
      creator({ id: "empty2", _count: { videos: 0 }, videos: [] }),
    ]);
    allTimeVideosByCreator.set("empty1", [
      video("e1a", "empty1", 50),
      video("e1b", "empty1", 10),
    ]);
    allTimeVideosByCreator.set("empty2", [video("e2a", "empty2", 999)]);

    const result = await listPopularCreators();

    // Efficiency: exactly ONE batched fallback query for BOTH empty creators.
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    const call = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(new Set(call.where.creatorId.in)).toEqual(
      new Set(["empty1", "empty2"]),
    );

    const byId = Object.fromEntries(result.map((r) => [r.id, r]));

    expect(byId.hit.recencyFallback).toBe(false);
    expect(byId.hit.videoCount).toBe(1);
    expect(byId.hit.topVideos.map((v: { id: string }) => v.id)).toEqual([
      "h1",
    ]);

    expect(byId.empty1.recencyFallback).toBe(true);
    expect(byId.empty1.videoCount).toBe(2);
    expect(byId.empty1.topVideos.map((v: { id: string }) => v.id)).toEqual([
      "e1a",
      "e1b",
    ]);

    expect(byId.empty2.recencyFallback).toBe(true);
    expect(byId.empty2.videoCount).toBe(1);
    expect(byId.empty2.topVideos.map((v: { id: string }) => v.id)).toEqual([
      "e2a",
    ]);
  });

  it("true zero videos ever: stays a plain zero, no fallback flag", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "dead", _count: { videos: 0 }, videos: [] }),
    ]);
    // No entry in allTimeVideosByCreator — the batched query legitimately
    // returns nothing for this creator (never scraped anything, ever).

    const result = await listPopularCreators();

    expect(result[0].videoCount).toBe(0);
    expect(result[0].recencyFallback).toBe(false);
    expect(result[0].topVideos).toEqual([]);
    // The service can't know in advance a creator is truly dead — it still
    // issues the one batched query for the empty-window set.
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
  });

  it("caps the fallback preview at 3 videos even against a large all-time catalog", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "c", _count: { videos: 0 }, videos: [] }),
    ]);
    allTimeVideosByCreator.set(
      "c",
      Array.from({ length: 199 }, (_, i) => video(`c${i}`, "c", 199 - i)),
    );

    const result = await listPopularCreators();

    expect(result[0].videoCount).toBe(199);
    expect(result[0].topVideos).toHaveLength(3);
    expect(result[0].topVideos.map((v) => v.id)).toEqual(["c0", "c1", "c2"]);
  });
});
