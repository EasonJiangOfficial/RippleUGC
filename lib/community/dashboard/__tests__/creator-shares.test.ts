/**
 * Unit tests for the creator-share rollup (lib/community/dashboard/
 * creator-shares.ts) — the data behind the brand dashboard's creator-share
 * donut band.
 *
 * Pinned:
 *  - MIXED dedup convention: `videos` + `totalViews` use same-video groups
 *    (cross-post = ONE video, reach counted once on its best-viewed copy)
 *    while `viewsByPlatform` is the RAW per-platform sum and `engagement`
 *    sums likes+comments over EVERY row.
 *  - `postsByPlatform` counts every row per platform INCLUDING Facebook (the
 *    zero-post card-hiding signal).
 *  - Deterministic output order (totalViews desc, videos desc, creatorId asc).
 *  - `aggregateCreatorShares` pins the PlatformPost read to the brand's
 *    campaign accounts when `scopeBrandId` is passed (#244) and returns the
 *    zeroed shape for an empty member list WITHOUT querying.
 *
 * Only prisma is mocked; the real rollup runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  aggregateCreatorShares,
  rollupCreatorShares,
  type CreatorSharePostRow,
} from "@/lib/community/dashboard/creator-shares";
import type { CreatorSharePlatform } from "@/lib/community/dashboard-types";

let fixtureId = 0;
function row(p: {
  creatorId: string;
  platform: CreatorSharePlatform;
  views?: number;
  likes?: number;
  comments?: number;
  uv?: string | null;
}): CreatorSharePostRow {
  return {
    id: `row-${++fixtureId}`, platformPostId: `post-${fixtureId}`,
    permalinkUrl: null, connectedAccountId: `account-${p.creatorId}`, postedAt: null,
    shareCount: null, savedCount: null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    platform: p.platform,
    viewCount: p.views ?? 0,
    likeCount: p.likes ?? 0,
    commentCount: p.comments ?? 0,
    connectedAccount: { userId: p.creatorId, username: null, campaignId: null },
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
  };
}

const NAMES = new Map<string, string | null>([
  ["alice", "Alice"],
  ["bob", "Bob"],
]);

describe("rollupCreatorShares · dedup vs raw math", () => {
  it.each([false, true])("retains twins' links and scheduled edges (reverse=%s)", (reverse) => {
    const linked = row({ creatorId: "alice", platform: "TIKTOK", views: 300, uv: "uv" });
    const twin = { ...row({ creatorId: "alice", platform: "TIKTOK", views: 350 }), platformPostId: linked.platformPostId };
    const rows = [
      linked, twin,
      row({ creatorId: "alice", platform: "INSTAGRAM", views: 100, uv: "uv" }),
      { ...row({ creatorId: "alice", platform: "INSTAGRAM", views: 80 }), scheduledPostTarget: { scheduledPostId: "scheduled" } },
      { ...row({ creatorId: "alice", platform: "FACEBOOK", views: 50 }), facebookCrosspostTarget: { scheduledPostId: "scheduled" } },
    ];
    if (reverse) rows.reverse();
    const { creators } = rollupCreatorShares(rows, NAMES);
    expect(creators[0]).toMatchObject({ videos: 2, totalViews: 430,
      viewsByPlatform: { INSTAGRAM: 180, TIKTOK: 350, FACEBOOK: 50, YOUTUBE: 0 } });
  });

  it.each([false, true])("a same-permalink rail pair with different platformPostIds counts once in the breakdown, like the total (reverse=%s)", (reverse) => {
    const rail = { ...row({ creatorId: "alice", platform: "TIKTOK", views: 1000, likes: 4 }),
      permalinkUrl: "https://www.tiktok.com/@alice/video/123" };
    const twin = { ...row({ creatorId: "alice", platform: "TIKTOK", views: 1000, likes: 4 }),
      permalinkUrl: "https://www.tiktok.com/@alice/video/123" };
    const rows = reverse ? [twin, rail] : [rail, twin];
    const { creators, postsByPlatform } = rollupCreatorShares(rows, NAMES);
    expect(creators[0]).toMatchObject({ videos: 1, totalViews: 1000, engagement: 4,
      viewsByPlatform: { INSTAGRAM: 0, TIKTOK: 1000, YOUTUBE: 0, FACEBOOK: 0 } });
    expect(postsByPlatform.TIKTOK).toBe(1);
  });

  it.each([false, true])("collapses a provider twin pair in per-platform views, posts and engagement (reverse=%s)", (reverse) => {
    const a = row({ creatorId: "alice", platform: "TIKTOK", views: 300, likes: 10, comments: 1 });
    const twin = { ...row({ creatorId: "alice", platform: "TIKTOK", views: 350, likes: 12, comments: 2 }), platformPostId: a.platformPostId };
    // An IG collab: one media id on two creators' accounts.
    const collabA = row({ creatorId: "alice", platform: "INSTAGRAM", views: 90 });
    const collabB = { ...row({ creatorId: "bob", platform: "INSTAGRAM", views: 90 }), platformPostId: collabA.platformPostId };
    const rows = [a, twin, collabA, collabB];
    if (reverse) rows.reverse();
    const { creators, postsByPlatform } = rollupCreatorShares(rows, NAMES);
    const alice = creators.find((c) => c.creatorId === "alice")!;
    const bob = creators.find((c) => c.creatorId === "bob")!;
    expect(alice.viewsByPlatform).toEqual({ INSTAGRAM: 90, TIKTOK: 350, YOUTUBE: 0, FACEBOOK: 0 });
    expect(alice.engagement).toBe(12 + 2); // the twin's best copy only
    expect(bob.viewsByPlatform.INSTAGRAM).toBe(90); // the collab still counts for each creator
    expect(postsByPlatform).toEqual({ INSTAGRAM: 1, TIKTOK: 1, YOUTUBE: 0, FACEBOOK: 0 });
  });

  it("de-dupes a cross-posted video: ONE video, reach = best copy; per-platform views stay RAW", () => {
    const { creators } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "INSTAGRAM", views: 100, uv: "uv1" }),
        row({ creatorId: "alice", platform: "TIKTOK", views: 300, uv: "uv1" }),
        row({ creatorId: "alice", platform: "FACEBOOK", views: 50, uv: "uv1" }),
      ],
      NAMES,
    );
    expect(creators).toHaveLength(1);
    const alice = creators[0];
    expect(alice.videos).toBe(1); // one UnifiedVideo, not three posts
    expect(alice.totalViews).toBe(300); // best-viewed copy only
    expect(alice.viewsByPlatform).toEqual({
      INSTAGRAM: 100,
      TIKTOK: 300,
      YOUTUBE: 0,
      FACEBOOK: 50, // Facebook participates in the per-platform split
    });
  });

  it("standalone posts each count one video and their raw views", () => {
    const { creators } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "INSTAGRAM", views: 10 }),
        row({ creatorId: "alice", platform: "INSTAGRAM", views: 20 }),
        row({ creatorId: "alice", platform: "YOUTUBE", views: 5, uv: "uv1" }),
        row({ creatorId: "alice", platform: "TIKTOK", views: 7, uv: "uv1" }),
      ],
      NAMES,
    );
    const alice = creators[0];
    expect(alice.videos).toBe(3); // 2 standalone + 1 unified
    expect(alice.totalViews).toBe(10 + 20 + 7); // standalones raw + best copy
  });

  it("engagement sums likes + comments over EVERY copy (no dedup)", () => {
    const { creators } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "INSTAGRAM", likes: 10, comments: 2, uv: "uv1" }),
        row({ creatorId: "alice", platform: "TIKTOK", likes: 30, comments: 5, uv: "uv1" }),
      ],
      NAMES,
    );
    expect(creators[0].engagement).toBe(10 + 2 + 30 + 5);
  });

  it("counts posts per platform (incl. Facebook) for the card-hiding signal", () => {
    const { postsByPlatform } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "INSTAGRAM" }),
        row({ creatorId: "alice", platform: "INSTAGRAM" }),
        row({ creatorId: "bob", platform: "FACEBOOK" }),
      ],
      NAMES,
    );
    expect(postsByPlatform).toEqual({
      INSTAGRAM: 2,
      TIKTOK: 0,
      YOUTUBE: 0,
      FACEBOOK: 1,
    });
  });

  it("resolves names from the identity map; unknown creators get null", () => {
    const { creators } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "TIKTOK", views: 2 }),
        row({ creatorId: "ghost", platform: "TIKTOK", views: 1 }),
      ],
      NAMES,
    );
    expect(creators.map((c) => [c.creatorId, c.name])).toEqual([
      ["alice", "Alice"],
      ["ghost", null],
    ]);
  });

  it("orders deterministically: totalViews desc, videos desc, creatorId asc", () => {
    const { creators } = rollupCreatorShares(
      [
        row({ creatorId: "bob", platform: "TIKTOK", views: 100 }),
        // alice ties bob on views but has MORE videos → ranks first.
        row({ creatorId: "alice", platform: "TIKTOK", views: 60 }),
        row({ creatorId: "alice", platform: "TIKTOK", views: 40 }),
        // carol + dave tie on everything → creatorId asc.
        row({ creatorId: "dave", platform: "TIKTOK", views: 10 }),
        row({ creatorId: "carol", platform: "TIKTOK", views: 10 }),
      ],
      NAMES,
    );
    expect(creators.map((c) => c.creatorId)).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);
  });

  it("returns the zeroed shape for no rows (no NaN, every platform present)", () => {
    const data = rollupCreatorShares([], NAMES);
    expect(data).toEqual({
      creators: [],
      postsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    });
  });
});

describe("aggregateCreatorShares · prisma read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("returns the zeroed shape for an empty member list WITHOUT querying", async () => {
    const data = await aggregateCreatorShares([], [], "brand-1");
    expect(data).toEqual({
      creators: [],
      postsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("pins the read to this brand's campaign accounts when scoped (#244)", async () => {
    await aggregateCreatorShares(
      ["alice"],
      [{ creatorId: "alice", name: "Alice" }],
      "brand-1",
    );
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["alice"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: "brand-1" });
  });

  it("omits the campaign pin when no scope is passed (pure rollup tests)", async () => {
    await aggregateCreatorShares(["alice"], []);
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount).not.toHaveProperty("campaign");
  });

  it("applies an explicit postedAt window when provided", async () => {
    const gte = new Date("2026-01-01T00:00:00Z");
    const lte = new Date("2026-01-31T23:59:59.999Z");
    await aggregateCreatorShares(
      ["alice"],
      [{ creatorId: "alice", name: "Alice" }],
      "brand-1",
      { gte, lte },
    );
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({ gte, lte });
  });

  it("rolls mocked prisma rows end-to-end (null counts coalesce to 0)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        ...row({ creatorId: "alice", platform: "INSTAGRAM" }),
        platform: "INSTAGRAM",
        viewCount: null,
        likeCount: null,
        commentCount: null,
        connectedAccount: { userId: "alice" },
        unifiedVideoLink: null,
      },
      {
        ...row({ creatorId: "alice", platform: "TIKTOK" }),
        platform: "TIKTOK",
        viewCount: 500,
        likeCount: 9,
        commentCount: 1,
        connectedAccount: { userId: "alice" },
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      },
    ]);
    const data = await aggregateCreatorShares(
      ["alice"],
      [{ creatorId: "alice", name: "Alice" }],
      "brand-1",
    );
    expect(data.creators).toEqual([
      {
        creatorId: "alice",
        name: "Alice",
        videos: 2,
        totalViews: 500,
        engagement: 10,
        viewsByPlatform: { INSTAGRAM: 0, TIKTOK: 500, YOUTUBE: 0, FACEBOOK: 0 },
      },
    ]);
    expect(data.postsByPlatform.INSTAGRAM).toBe(1);
    expect(data.postsByPlatform.TIKTOK).toBe(1);
  });
});

describe("rollupCreatorShares · a platform with no slot (Snapchat)", () => {
  it("skips the row in the per-platform breakdown only; totals still count it (no NaN)", () => {
    const { creators, postsByPlatform } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "INSTAGRAM", views: 100 }),
        row({ creatorId: "alice", platform: "SNAPCHAT" as CreatorSharePlatform, views: 999, likes: 5 }),
      ],
      NAMES,
    );
    expect(postsByPlatform).toEqual({ INSTAGRAM: 1, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 });
    expect(creators[0]).toMatchObject({ totalViews: 1099, videos: 2, engagement: 0,
      viewsByPlatform: { INSTAGRAM: 100, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 } });
    expect(JSON.stringify({ creators, postsByPlatform })).not.toContain("null");
  });

  it("a video whose best copy is Snapchat counts at that copy, and a Snapchat-only creator still appears", () => {
    const { creators } = rollupCreatorShares(
      [
        row({ creatorId: "alice", platform: "INSTAGRAM", views: 100, uv: "uv" }),
        row({ creatorId: "alice", platform: "SNAPCHAT" as CreatorSharePlatform, views: 999, uv: "uv" }),
        row({ creatorId: "bob", platform: "SNAPCHAT" as CreatorSharePlatform, views: 40 }),
      ],
      NAMES,
    );
    expect(creators.find((c) => c.creatorId === "alice")).toMatchObject({ videos: 1, totalViews: 999 });
    expect(creators.find((c) => c.creatorId === "bob")).toMatchObject({ videos: 1, totalViews: 40,
      viewsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 } });
  });
});
