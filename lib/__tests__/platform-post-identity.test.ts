/**
 * Cross-provider post identity — a post that exists under TWO providers must
 * be counted ONCE.
 *
 * Production shape: one social account connected through both Outstand and
 * Post for Me. The two providers issue different `platformUserId` values, so
 * the account exists twice and each provider synced its own full set of
 * PlatformPost rows for the same media (247 Instagram pairs). No read path
 * filters aggregation on `ConnectedAccount.provider`, so every unscoped
 * counter saw one post as two.
 *
 * The first block tests the shared rule; the second runs it through a REAL
 * counter (`aggregateMemberViewStats`, the helper the community totals, the
 * per-creator video counts and avg-views-per-video all read).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { platformPost: { findMany: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  dedupePlatformPosts,
  platformPostKey,
} from "@/lib/platform-post-identity";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

describe("dedupePlatformPosts", () => {
  it.each([false, true])("keeps the maximum when both copies have views (reverse=%s)", (reverse) => {
    const rows = [
      { platform: "TIKTOK", platformPostId: "shared", viewCount: 300 },
      { platform: "TIKTOK", platformPostId: "shared", viewCount: 450 },
    ];
    if (reverse) rows.reverse();
    expect(dedupePlatformPosts(rows).map((p) => p.viewCount)).toEqual([450]);
  });

  it("counts the same media fetched under two providers once", () => {
    const rows = [
      { platform: "INSTAGRAM", platformPostId: "18001", viewCount: 4200 },
      { platform: "INSTAGRAM", platformPostId: "18001", viewCount: 0 },
    ];
    expect(dedupePlatformPosts(rows)).toHaveLength(1);
  });

  it("keeps the real reading, never the sum and never the empty copy", () => {
    // The Outstand copies have never been synced: viewCount 0, viewsSyncedAt
    // null. Summing would be wrong the moment a duplicate DOES carry a
    // reading, and keeping the empty copy would erase a real one.
    const out = dedupePlatformPosts([
      { platform: "INSTAGRAM", platformPostId: "18001", viewCount: 0 },
      { platform: "INSTAGRAM", platformPostId: "18001", viewCount: 4200 },
    ]);
    expect(out).toEqual([
      { platform: "INSTAGRAM", platformPostId: "18001", viewCount: 4200 },
    ]);
  });

  it("keeps the first row's position when a later copy wins on views", () => {
    // Order-stable: the Top-Videos grid pins a deterministic orderBy so its
    // baked page and its paginated page agree. Dedupe must not reshuffle.
    const out = dedupePlatformPosts([
      { platform: "TIKTOK", platformPostId: "a", viewCount: 0 },
      { platform: "TIKTOK", platformPostId: "b", viewCount: 5 },
      { platform: "TIKTOK", platformPostId: "a", viewCount: 9 },
    ]);
    expect(out.map((r) => r.platformPostId)).toEqual(["a", "b"]);
    expect(out[0].viewCount).toBe(9);
  });

  it("never merges across platforms — a media id is unique only within one", () => {
    const rows = [
      { platform: "INSTAGRAM", platformPostId: "123", viewCount: 1 },
      { platform: "TIKTOK", platformPostId: "123", viewCount: 2 },
    ];
    expect(dedupePlatformPosts(rows)).toHaveLength(2);
    expect(platformPostKey(rows[0])).not.toBe(platformPostKey(rows[1]));
  });

  it("never merges on a MISSING id — absence is not identity", () => {
    const rows = [
      { platform: "INSTAGRAM", platformPostId: null, viewCount: 1 },
      { platform: "INSTAGRAM", platformPostId: null, viewCount: 2 },
    ];
    expect(dedupePlatformPosts(rows)).toHaveLength(2);
  });

  it("does not mutate its input", () => {
    const rows = [
      { platform: "INSTAGRAM", platformPostId: "1", viewCount: 0 },
      { platform: "INSTAGRAM", platformPostId: "1", viewCount: 9 },
    ];
    const before = JSON.stringify(rows);
    dedupePlatformPosts(rows);
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe("aggregateMemberViewStats with a cross-provider duplicate", () => {
  beforeEach(() => vi.clearAllMocks());

  let fixtureId = 0;
  const pp = (
    userId: string,
    platformPostId: string,
    viewCount: number | null,
  ) => ({
    id: `row-${++fixtureId}`, permalinkUrl: null, connectedAccountId: `account-${userId}`,
    likeCount: null, commentCount: null, shareCount: null, savedCount: null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    viewCount,
    postedAt: null,
    platform: "INSTAGRAM",
    platformPostId,
    connectedAccount: { userId },
    unifiedVideoLink: null,
  });

  it("counts one real post once, however many providers synced it", async () => {
    // Exactly the production shape: the Outstand copy is live (its account has
    // no campaign and no disconnectedAt, so neither accidental guard hides it)
    // and carries no reading.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("A", "18001", 4200),
      pp("A", "18001", 0), // OUTSTAND twin
      pp("A", "18002", 100),
      pp("A", "18002", 0), // OUTSTAND twin
    ]);

    const out = await aggregateMemberViewStats(["A"]);

    expect(out.byCreator.get("A")).toEqual({
      videosPosted: 2,
      totalViews: 4300,
      allCopiesViews: 4300,
    });
    expect(out.totalVideos).toBe(2);
    expect(out.totalViews).toBe(4300);
  });

  it("does not deflate average views per video", async () => {
    // The defect this closes: the duplicates added videos but no views, so the
    // creators-health avg-views-per-video row divided real views by an
    // inflated count.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("A", "18001", 1000),
      pp("A", "18001", 0),
    ]);
    const out = await aggregateMemberViewStats(["A"]);
    const stats = out.byCreator.get("A")!;
    expect(stats.totalViews / stats.videosPosted).toBe(1000);
  });
});
