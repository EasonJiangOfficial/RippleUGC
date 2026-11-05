/**
 * Unit tests for the CREATOR-FACING member-view aggregation
 * (`aggregateMemberLeaderboard`). Exercises METRIC CORRECTNESS against a mocked
 * Prisma + the REAL shared `aggregateMemberViewStats` (so de-dup is tested
 * end-to-end):
 *   - total views, de-duped video count (cross-platform UnifiedVideo → 1 video),
 *     and avg views per video.
 *   - engagement rate = (likes + comments) / views, 0 when no views.
 *   - posting cadence (videos/week) over the active span.
 *   - follower count summed across connected accounts.
 *   - distinct platforms; zero-content members still appear.
 *   - ranking by views with the viewer flagged.
 *   - NO money field on any row.
 *
 * NOTE: `setPosts` takes a second (`dedup`) row set that only a separate stats
 * read (selecting no `caption`) would receive. The aggregation now derives the
 * stats from its ONE drill-down read; the one-read test feeds divergent rows
 * there to prove it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    _type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${id}` : null),
}));

import {
  aggregateMemberLeaderboard,
  getCommunityMemberIds,
} from "@/lib/community/member-view/aggregate";

const VIEWER = "viewer";
const A = "creator-a";
const B = "creator-b";

/** A PlatformPost row as the ENGAGEMENT scan selects it. */
interface EngagementPost {
  id: string;
  platform: string;
  mediaUrl: string | null;
  caption: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  connectedAccount: { userId: string };
  unifiedVideoLink: { unifiedVideoId: string } | null;
  /** Defaults to the row id; set it equal on two rows to make provider twins. */
  platformPostId?: string;
}

/** A PlatformPost row as the DE-DUP (view-stats) scan selects it. */
type DedupPost = import("@/lib/org/same-video-rows").SameVideoPostRow;

/**
 * Wire `platformPost.findMany` to return the engagement rows OR the de-dup rows
 * depending on the `select` shape the caller passes — order-independent.
 */
function setPosts(engagement: EngagementPost[], dedup: DedupPost[]): void {
  mockPrisma.platformPost.findMany.mockImplementation((args: {
    select?: Record<string, unknown>;
  }) => {
    // The shared stats read carries the scheduling edges; the engagement read does not.
    // Only the drill-down scan selects caption; the shared stats read does not.
    if (args?.select?.caption) return Promise.resolve(engagement);
    return Promise.resolve(dedup);
  });
}

/** Shorthand: build a dedup row from an engagement row (+ optional UnifiedVideo). */
function toDedup(p: EngagementPost, unifiedVideoId?: string): DedupPost {
  return {
    id: p.id, platformPostId: p.platformPostId ?? p.id, platform: p.platform as DedupPost["platform"],
    permalinkUrl: null, connectedAccountId: `account-${p.connectedAccount.userId}`,
    postedAt: p.postedAt, likeCount: p.likeCount, commentCount: p.commentCount,
    shareCount: null, savedCount: null, scheduledPostTarget: null, facebookCrosspostTarget: null,
    viewCount: p.viewCount,
    connectedAccount: { userId: p.connectedAccount.userId, username: null, campaignId: null },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
  };
}

function post(
  id: string,
  userId: string,
  views: number,
  opts: Partial<EngagementPost> = {},
): EngagementPost {
  return {
    id,
    platform: "INSTAGRAM",
    mediaUrl: null,
    caption: null,
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-01-01T00:00:00Z"),
    connectedAccount: { userId },
    unifiedVideoLink: null,
    ...opts,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getCommunityMemberIds", () => {
  it("returns the creatorIds of every BrandMembership for the community", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: A },
      { creatorId: B },
    ]);
    const ids = await getCommunityMemberIds("community-1");
    expect(ids).toEqual([A, B]);
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalledWith({
      where: { brandId: "community-1" },
      select: { creatorId: true },
    });
  });

  it("returns [] for a community with no members", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    expect(await getCommunityMemberIds("empty")).toEqual([]);
  });
});

describe("aggregateMemberLeaderboard — metric correctness", () => {
  it("header stats and tiles come from ONE read, so a sync between reads cannot split them", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    const a1 = post("a1", A, 100);
    // A second read (the old separate stats query) would see a later sync.
    setPosts([a1], [{ ...toDedup(a1), viewCount: 999 }]);
    const [r] = await aggregateMemberLeaderboard([A], VIEWER);
    expect(r.totalViews).toBe(100);
    expect(r.videos.reduce((sum, v) => sum + v.views, 0)).toBe(r.totalViews);
    expect(r.videoCount).toBe(r.videos.length);
  });

  it.each([false, true])("twin rows: drill-down tiles count the video once and sum to totalViews (reverse=%s)", async (reverse) => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    // One TikTok post synced on two live rows; only the LOWER-viewed copy
    // carries the UnifiedVideo link that also joins the IG copy.
    const engagement = [
      post("tt-linked", A, 300, { platform: "TIKTOK", platformPostId: "tt-1", unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      post("tt-twin", A, 350, { platform: "TIKTOK", platformPostId: "tt-1" }),
      post("ig", A, 100, { unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
    ];
    if (reverse) engagement.reverse();
    setPosts(engagement, engagement.map((p) => toDedup(p, p.unifiedVideoLink?.unifiedVideoId)));
    const [r] = await aggregateMemberLeaderboard([A], VIEWER);
    expect(r.videoCount).toBe(1);
    expect(r.totalViews).toBe(350);
    expect(r.videos.map((v) => v.views)).toEqual([350]);
    expect(r.videos.reduce((sum, v) => sum + v.views, 0)).toBe(r.totalViews);
    expect(r.avgViews).toBe(350);
  });

  it("returns [] for no members without querying", async () => {
    const rows = await aggregateMemberLeaderboard([], VIEWER);
    expect(rows).toEqual([]);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("computes total views, de-duped video count, and avg views", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    // Alice cross-posts ONE video to 2 platforms (same UnifiedVideo "uv-1") plus
    // a standalone video → de-duped video count = 2, total views = 600.
    const p1 = post("p1", A, 300, {
      platform: "INSTAGRAM",
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    const p2 = post("p2", A, 200, {
      platform: "TIKTOK",
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    const p3 = post("p3", A, 100, {
      platform: "INSTAGRAM",
      postedAt: new Date("2026-01-08T00:00:00Z"),
    });
    setPosts(
      [p1, p2, p3],
      [toDedup(p1, "uv-1"), toDedup(p2, "uv-1"), toDedup(p3)],
    );

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.totalViews).toBe(400); // best cross-platform copy (300) + standalone (100)
    expect(r.videoCount).toBe(2); // uv-1 (cross-post) counts once + standalone
    expect(r.avgViews).toBe(200); // 400 / 2
    expect(r.platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
  });

  it("computes engagement rate = (likes + comments) / views, 0 when no views", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
      { id: B, name: "Bob", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const a1 = post("a1", A, 1000, { likeCount: 80, commentCount: 20 });
    // Bob: a post with ZERO views → engagement must be 0, never NaN.
    const b1 = post("b1", B, 0, {
      platform: "TIKTOK",
      likeCount: 5,
      commentCount: 5,
    });
    setPosts([a1, b1], [toDedup(a1), toDedup(b1)]);

    const rows = await aggregateMemberLeaderboard([A, B], VIEWER);
    const alice = rows.find((r) => r.creatorId === A)!;
    const bob = rows.find((r) => r.creatorId === B)!;
    expect(alice.engagementRate).toBeCloseTo(0.1, 6); // 100 / 1000
    expect(bob.engagementRate).toBe(0); // 0 views → 0, not NaN
    expect(Number.isNaN(bob.engagementRate)).toBe(false);
  });

  it("computes posting cadence (videos/week) over the active span", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    // 3 posts spanning exactly 14 days (2 weeks) → 3 / 2 = 1.5 per week.
    const posts = [
      post("p0", A, 10, { postedAt: new Date("2026-03-01T00:00:00Z") }),
      post("p1", A, 10, { postedAt: new Date("2026-03-08T00:00:00Z") }),
      post("p2", A, 10, { postedAt: new Date("2026-03-15T00:00:00Z") }),
    ];
    setPosts(posts, posts.map((p) => toDedup(p)));

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    expect(rows[0].postsPerWeek).toBeCloseTo(1.5, 6);
  });

  it("cadence is 0 for a member with fewer than 2 dated posts", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const p = post("p1", A, 10, { postedAt: new Date("2026-04-01T00:00:00Z") });
    setPosts([p], [toDedup(p)]);

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    expect(rows[0].postsPerWeek).toBe(0);
  });

  it("sums followers across the member's connected accounts", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
    ]);
    setPosts([], []);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { userId: A, followersCount: 1200 },
      { userId: A, followersCount: 800 },
      { userId: A, followersCount: null }, // null coalesces to 0
    ]);

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    expect(rows[0].followers).toBe(2000);
  });

  it("includes zero-content members (freshly joined creators still render)", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
      { id: B, name: "NewbieBob", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const a1 = post("a1", A, 500, {
      postedAt: new Date("2026-05-01T00:00:00Z"),
    });
    setPosts([a1], [toDedup(a1)]);

    const rows = await aggregateMemberLeaderboard([A, B], VIEWER);
    expect(rows).toHaveLength(2);
    const bob = rows.find((r) => r.creatorId === B)!;
    expect(bob.totalViews).toBe(0);
    expect(bob.videoCount).toBe(0);
    expect(bob.avgViews).toBe(0);
    expect(bob.engagementRate).toBe(0);
    expect(bob.postsPerWeek).toBe(0);
    expect(bob.followers).toBe(0);
    expect(bob.videos).toEqual([]);
    expect(bob.platforms).toEqual([]);
    // Lower views → lower rank (last).
    expect(bob.rank).toBe(2);
  });

  it("flags the viewer's row and ranks by views desc", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: A, name: "Alice", image: null },
      { id: B, name: "Bob", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const pa = post("a1", A, 900);
    const pv = post("v1", VIEWER, 500);
    const pb = post("b1", B, 100);
    setPosts([pa, pv, pb], [toDedup(pa), toDedup(pv), toDedup(pb)]);

    const rows = await aggregateMemberLeaderboard([VIEWER, A, B], VIEWER);
    expect(rows.map((r) => r.creatorId)).toEqual([A, VIEWER, B]);
    expect(rows.map((r) => r.rank)).toEqual([1, 2, 3]);
    const flagged = rows.filter((r) => r.isViewer);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].creatorId).toBe(VIEWER);
    expect(flagged[0].rank).toBe(2);
  });

  it("breaks view ties on videoCount then name (stable order)", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Zara", image: null }, // same views as B, fewer videos
      { id: B, name: "Aaron", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    // Both have 1000 total views; B has 2 videos, A has 1 → B ranks first.
    const a1 = post("a1", A, 1000);
    const b1 = post("b1", B, 600, { postedAt: new Date("2026-01-01") });
    const b2 = post("b2", B, 400, { postedAt: new Date("2026-01-02") });
    setPosts(
      [a1, b1, b2],
      [toDedup(a1, "uv-a"), toDedup(b1, "uv-b1"), toDedup(b2, "uv-b2")],
    );

    const rows = await aggregateMemberLeaderboard([A, B], VIEWER);
    expect(rows.map((r) => r.creatorId)).toEqual([B, A]);
    expect(rows[0].videoCount).toBe(2);
    expect(rows[1].videoCount).toBe(1);
  });

  it("owner case 505/11/1 + 662/4/0: the cross-post row shows 662 / 11 / 1, never sums", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    const tt = post("tt", A, 505, {
      platform: "TIKTOK",
      likeCount: 11,
      commentCount: 1,
      unifiedVideoLink: { unifiedVideoId: "uv-owner" },
    });
    const yt = post("yt", A, 662, {
      platform: "YOUTUBE",
      likeCount: 4,
      commentCount: 0,
      unifiedVideoLink: { unifiedVideoId: "uv-owner" },
    });
    setPosts([tt, yt], [toDedup(tt, "uv-owner"), toDedup(yt, "uv-owner")]);

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    expect(rows[0].videos).toHaveLength(1);
    const v = rows[0].videos[0];
    expect(v.id).toBe("yt"); // most-viewed copy represents the video
    expect(v.views).toBe(662);
    expect(v.likes).toBe(11);
    expect(v.comments).toBe(1);
    expect(v.engagementRate).toBeCloseTo(12 / 662, 6);
  });

  it("orders each member's drill-down videos newest-first with per-video engagement", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const old = post("old", A, 1000, {
      platform: "INSTAGRAM",
      mediaUrl: "https://t/old.jpg",
      caption: "old",
      likeCount: 50,
      commentCount: 50,
      postedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const fresh = post("new", A, 2000, {
      platform: "TIKTOK",
      mediaUrl: "https://t/new.jpg",
      caption: "new",
      postedAt: new Date("2026-02-01T00:00:00Z"),
    });
    setPosts([old, fresh], [toDedup(old), toDedup(fresh)]);

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    const vids = rows[0].videos;
    expect(vids.map((v) => v.id)).toEqual(["new", "old"]); // newest first
    const oldVid = vids.find((v) => v.id === "old")!;
    expect(oldVid.engagementRate).toBeCloseTo(0.1, 6); // (50+50)/1000
    expect(oldVid.thumbnailUrl).toBe("heal:old");
    const newVid = vids.find((v) => v.id === "new")!;
    expect(newVid.engagementRate).toBe(0); // 0 interactions
  });

  it("emits NO money field on any row", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const a1 = post("a1", A, 100, { likeCount: 1, commentCount: 1 });
    setPosts([a1], [toDedup(a1)]);

    const rows = await aggregateMemberLeaderboard([A], VIEWER);
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === "object") {
        for (const [k, val] of Object.entries(v)) {
          keys.add(k.toLowerCase());
          walk(val);
        }
      }
    };
    walk(rows);
    for (const frag of ["earning", "pay", "payout", "amount", "revenue", "bonus"]) {
      for (const k of keys) {
        expect(k.includes(frag), `money key "${k}" leaked`).toBe(false);
      }
    }
  });
});
