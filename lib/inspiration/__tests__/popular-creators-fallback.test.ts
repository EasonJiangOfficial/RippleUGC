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
 * data for every empty-window creator on the page is fetched via TWO batched
 * queries (a bounded `$queryRaw` for the top-N-per-creator rows, a cheap
 * `publicCreatorVideo.groupBy` for the all-time count) — never one query per
 * creator — so a page full of dormant creators doesn't turn into an N+1.
 *
 * Prisma is fully mocked; we exercise the service in isolation, following the
 * house pattern in videos-list-edge-cases.test.ts (hoisted prismaMock,
 * asserted directly rather than through the mocked module import).
 *
 * The `$queryRaw` mock reads the REAL `Prisma.Sql` object's `.values` array
 * (creatorIds followed by the per-creator cap) — it doesn't parse the SQL
 * text, but it does exercise the actual `Prisma.sql`/`Prisma.join` call the
 * production code makes, and applies the SAME per-creator cap the query
 * asks for, so `ALL_TIME_TOP_N_PER_CREATOR-per-creator-boundedness` tests
 * below fail if the production code stops asking for a bounded result.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));
import type { Prisma } from "@prisma/client";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: { findMany: vi.fn() },
    publicCreatorVideo: { groupBy: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  listPopularCreators,
  ALL_TIME_TOP_N_PER_CREATOR,
} from "@/lib/inspiration/popular-creators";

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

  // Mimics the ROW_NUMBER()-windowed raw query: per-creator top-N by
  // viewCount, capped at whatever the production code asked for (read off
  // the REAL Prisma.Sql object's `.values`, not re-derived independently).
  prismaMock.$queryRaw.mockImplementation(async (query: Prisma.Sql) => {
    const values = query.values as unknown[];
    const cap = values[values.length - 1] as number;
    const ids = values.slice(0, -1) as string[];
    const perCreatorCount = new Map<string, number>();
    const capped: ReturnType<typeof video>[] = [];
    for (const id of ids) {
      const rows = [...(allTimeVideosByCreator.get(id) ?? [])].sort(
        (a, b) => b.viewCount - a.viewCount,
      );
      for (const row of rows) {
        const seen = perCreatorCount.get(id) ?? 0;
        if (seen >= cap) break;
        capped.push(row);
        perCreatorCount.set(id, seen + 1);
      }
    }
    return capped;
  });

  // Mimics groupBy's real behavior: only creators with ≥1 matching row
  // appear in the result at all.
  prismaMock.publicCreatorVideo.groupBy.mockImplementation(
    async ({ where }: { where: { creatorId: { in: string[] } } }) => {
      const ids = where.creatorId.in;
      return ids
        .map((id) => ({
          creatorId: id,
          _count: { _all: (allTimeVideosByCreator.get(id) ?? []).length },
        }))
        .filter((g) => g._count._all > 0);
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
    // The (all-time) count excludes them too.
    expect(prismaMock.publicCreatorVideo.groupBy.mock.calls[0][0].where).toMatchObject({
      thumbnailDeadAt: null,
    });
  });
});

describe("listPopularCreators — placeholder-handle exclusion (2026-07-26, defence-in-depth for a1)", () => {
  it("sends a NOT/startsWith(ref:, insensitive) exclusion on username in the where clause", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);

    await listPopularCreators();

    const call = prismaMock.publicCreator.findMany.mock.calls[0][0];
    expect(call.where.NOT).toEqual({
      username: { startsWith: "ref:", mode: "insensitive" },
    });
  });

  // Behavioral proof, not just a call-shape assertion: apply the EXACT where
  // clause the production code sends against a small fixture set, the same
  // way a real Postgres WHERE would — this is what actually proves a
  // placeholder-username row with isPopular:true never reaches the caller,
  // even before the next daily reconcile tick demotes it for real.
  it("omits a placeholder-username creator from the result even though isPopular is true in the (mocked) DB", async () => {
    const all = [
      creator({
        id: "real",
        username: "writingwitheason",
        _count: { videos: 1 },
        videos: [video("v1", "real", 500)],
      }),
      creator({
        id: "stub",
        username: "ref:instagram:3917425314200894411",
        _count: { videos: 1 },
        videos: [video("v2", "stub", 900_000)],
      }),
      creator({
        id: "stub-upper",
        username: "REF:tiktok:123",
        _count: { videos: 1 },
        videos: [video("v3", "stub-upper", 900_000)],
      }),
    ];
    prismaMock.publicCreator.findMany.mockImplementation(
      async ({ where }: { where: { NOT?: { username?: { startsWith: string; mode?: string } } } }) => {
        const clause = where.NOT?.username;
        if (!clause) return all;
        const prefix = clause.mode === "insensitive" ? clause.startsWith.toLowerCase() : clause.startsWith;
        return all.filter((c) => {
          const username = c.username!;
          const uname = clause.mode === "insensitive" ? username.toLowerCase() : username;
          return !uname.startsWith(prefix);
        });
      },
    );

    const result = await listPopularCreators();

    expect(result.map((r) => r.id)).toEqual(["real"]);
  });
});

describe("listPopularCreators — recency-window fallback", () => {
  it("window-hit: count is ALL-TIME, not the 30-day window (owner 2026-10-17: '1 videos' for a 118-video creator)", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "a", _count: { videos: 1 }, videos: [video("r1", "a", 50)] }),
    ]);
    allTimeVideosByCreator.set("a", [
      video("r1", "a", 50),
      ...Array.from({ length: 117 }, (_, i) => video(`old${i}`, "a", 10_000 - i)),
    ]);

    const result = await listPopularCreators();

    expect(result[0].videoCount).toBe(118);
    expect(result[0].recencyFallback).toBe(false);
    // The recent video leads; the thin window is topped up from the all-time best.
    expect(result[0].topVideos.map((v) => v.id)).toEqual(["r1", "old0", "old1"]);
  });

  it("window-hit with 3+ recent: previews stay the recent top 3, count stays all-time", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({
        id: "a",
        _count: { videos: 3 },
        videos: [video("r1", "a", 500), video("r2", "a", 300), video("r3", "a", 100)],
      }),
    ]);
    allTimeVideosByCreator.set("a", [
      video("r1", "a", 500), video("r2", "a", 300), video("r3", "a", 100),
      video("big", "a", 99_999), video("old", "a", 5),
    ]);

    const result = await listPopularCreators();

    expect(result[0].videoCount).toBe(5);
    expect(result[0].topVideos.map((v) => v.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("never duplicates a preview that is both recent and an all-time top video", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "a", _count: { videos: 1 }, videos: [video("v1", "a", 900)] }),
    ]);
    allTimeVideosByCreator.set("a", [video("v1", "a", 900), video("v2", "a", 800)]);

    const result = await listPopularCreators();

    expect(result[0].topVideos.map((v) => v.id)).toEqual(["v1", "v2"]);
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
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const rawQuery = prismaMock.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(rawQuery.values).toEqual(["b", ALL_TIME_TOP_N_PER_CREATOR]);
    expect(prismaMock.publicCreatorVideo.groupBy).toHaveBeenCalledTimes(1);
    expect(prismaMock.publicCreatorVideo.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { creatorId: { in: ["b"] }, thumbnailDeadAt: null },
      }),
    );
  });

  it("mixed list: batches every creator into a SINGLE all-time query", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({
        id: "hit",
        _count: { videos: 1 },
        videos: [video("h1", "hit", 200)],
      }),
      creator({ id: "empty1", _count: { videos: 0 }, videos: [] }),
      creator({ id: "empty2", _count: { videos: 0 }, videos: [] }),
    ]);
    allTimeVideosByCreator.set("hit", [video("h1", "hit", 200)]);
    allTimeVideosByCreator.set("empty1", [
      video("e1a", "empty1", 50),
      video("e1b", "empty1", 10),
    ]);
    allTimeVideosByCreator.set("empty2", [video("e2a", "empty2", 999)]);

    const result = await listPopularCreators();

    // Efficiency: exactly ONE batched all-time query (of each kind) for the
    // whole page.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const rawQuery = prismaMock.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(new Set(rawQuery.values.slice(0, -1))).toEqual(
      new Set(["hit", "empty1", "empty2"]),
    );
    expect(prismaMock.publicCreatorVideo.groupBy).toHaveBeenCalledTimes(1);
    const call = prismaMock.publicCreatorVideo.groupBy.mock.calls[0][0];
    expect(new Set(call.where.creatorId.in)).toEqual(
      new Set(["hit", "empty1", "empty2"]),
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
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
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

    // The COUNT still reflects the true all-time catalog size (from the
    // cheap groupBy aggregate)...
    expect(result[0].videoCount).toBe(199);
    // ...but the raw query asks the DB for a BOUNDED number of rows per
    // creator — it is the query itself that is bounded, not a client-side
    // slice after fetching all 199 rows over the wire.
    expect(result[0].topVideos).toHaveLength(ALL_TIME_TOP_N_PER_CREATOR);
    expect(result[0].topVideos.map((v) => v.id)).toEqual(["c0", "c1", "c2"]);
    const rawQuery = prismaMock.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(rawQuery.values[rawQuery.values.length - 1]).toBe(
      ALL_TIME_TOP_N_PER_CREATOR,
    );
  });

  it("boundedness: one creator's huge historical catalog never crowds out another dormant creator's top videos", async () => {
    // Regression guard for the original bug: a single global `findMany` +
    // "keep first 3 seen" trick relied on a GLOBAL sort, so a prolific
    // creator's huge catalog could, in principle, entirely dominate a
    // shared row budget. The per-creator ROW_NUMBER() partition means each
    // creator gets its own top-N regardless of how large any OTHER
    // creator's catalog is.
    prismaMock.publicCreator.findMany.mockResolvedValue([
      creator({ id: "prolific", _count: { videos: 0 }, videos: [] }),
      creator({ id: "quiet", _count: { videos: 0 }, videos: [] }),
    ]);
    allTimeVideosByCreator.set(
      "prolific",
      // 500 videos, all with higher viewCounts than "quiet"'s single video.
      Array.from({ length: 500 }, (_, i) => video(`p${i}`, "prolific", 10_000 - i)),
    );
    allTimeVideosByCreator.set("quiet", [video("q1", "quiet", 5)]);

    const result = await listPopularCreators();
    const byId = Object.fromEntries(result.map((r) => [r.id, r]));

    expect(byId.prolific.videoCount).toBe(500);
    expect(byId.prolific.topVideos).toHaveLength(ALL_TIME_TOP_N_PER_CREATOR);
    // "quiet" still gets its own (small) top-videos slice, unaffected by
    // "prolific" having 500x the catalog size.
    expect(byId.quiet.videoCount).toBe(1);
    expect(byId.quiet.topVideos.map((v) => v.id)).toEqual(["q1"]);
  });
});
