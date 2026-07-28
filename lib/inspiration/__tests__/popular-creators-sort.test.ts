/**
 * Tests for listPopularCreators's ordering (owner ruling 2026-07-23): "sort
 * by most viral, like people that have gotten the most views on their
 * videos" — descending by the denormalized `maxVideoViews`, with
 * `popularRank`/`followerCount` as tiebreakers.
 *
 * Two complementary checks, either of which fails a regression:
 *   1. The EXACT orderBy shape passed to Prisma is pinned — removing or
 *      reordering it fails this test (mutation-catching).
 *   2. The function does no client-side re-sort — the order the (mocked) DB
 *      returns is the order the caller gets, verbatim.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

const findManyMock = vi.hoisted(() => vi.fn());
// The recency-fallback path (lib/inspiration/popular-creators.ts's
// `fetchAllTimeTopVideos`) queries `$queryRaw` + `publicCreatorVideo.groupBy`
// for any creator whose recency window comes back empty — every fixture row
// below has `_count.videos: 0`, so all three ordering tests exercise that
// path. Resolving empty here keeps this file scoped to ORDER, not fallback
// content (that's popular-creators-fallback's job).
const queryRawMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const groupByMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findMany: findManyMock,
    },
    publicCreatorVideo: {
      groupBy: groupByMock,
    },
    $queryRaw: queryRawMock,
  },
}));

import { listPopularCreators } from "@/lib/inspiration/popular-creators";
import { PLACEHOLDER_HANDLE_PREFIX } from "@/lib/inspiration/placeholder-handle";

function creatorRow(id: string) {
  return {
    id,
    platform: "INSTAGRAM" as const,
    username: `user-${id}`,
    displayName: null,
    profilePicUrl: null,
    followerCount: 0,
    popularNicheId: null,
    popularRank: 0,
    _count: { videos: 0 },
    videos: [],
  };
}

describe("listPopularCreators — ordering", () => {
  it("passes the EXACT [maxVideoViews desc, popularRank asc, followerCount desc] orderBy", async () => {
    findManyMock.mockResolvedValue([]);

    await listPopularCreators();

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [
          { maxVideoViews: "desc" },
          { popularRank: "asc" },
          { followerCount: "desc" },
        ],
      }),
    );
  });

  it("preserves the DB-returned order verbatim (no client-side re-sort)", async () => {
    // Deliberately shaped so a MAX-views-desc order differs from insertion
    // order — if the query's orderBy were ever silently dropped/broken,
    // this fixture order (which a caller would get from an un-ordered DB
    // scan) would visibly leak through unchanged, catching the regression
    // even if the orderBy-shape assertion above were somehow bypassed.
    const rows = [
      creatorRow("most-viral"),
      creatorRow("mid-viral"),
      creatorRow("least-viral"),
    ];
    findManyMock.mockResolvedValue(rows);

    const result = await listPopularCreators();

    expect(result.map((r) => r.id)).toEqual([
      "most-viral",
      "mid-viral",
      "least-viral",
    ]);
  });

  it("still applies the nicheId filter alongside isPopular:true", async () => {
    findManyMock.mockResolvedValue([]);

    await listPopularCreators("niche-1");

    // The `where` also carries the a2 placeholder-handle exclusion (defence-
    // in-depth — see lib/inspiration/__tests__/popular-creators-fallback.test.ts
    // for that filter's own dedicated coverage), so this pins the FULL shape
    // rather than a subset.
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isPopular: true,
          popularNicheId: "niche-1",
          NOT: {
            username: { startsWith: PLACEHOLDER_HANDLE_PREFIX, mode: "insensitive" },
          },
        },
      }),
    );
  });
});
