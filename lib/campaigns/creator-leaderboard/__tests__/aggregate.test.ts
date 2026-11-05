/**
 * Unit tests for the CREATOR-FACING per-campaign leaderboard aggregation
 * (`aggregateCampaignCreatorLeaderboard` + `getCampaignCreatorIds`).
 *
 * Exercises METRIC CORRECTNESS against a mocked Prisma + the REAL shared
 * `aggregateMemberViewStats` (so cross-platform UnifiedVideo de-dup is tested
 * end-to-end), plus the security-critical invariants:
 *   - total views, de-duped video count (cross-platform UnifiedVideo → 1 video),
 *     avg views, engagement rate, distinct platforms, per-video drill-down.
 *   - the campaign SCOPE is applied to the ONE PlatformPost read (stats and
 *     tiles share it), filtered by `connectedAccount.campaignId`.
 *   - getCampaignCreatorIds returns DISTINCT live-account userIds for a campaign.
 *   - ranking by views with the viewer flagged; ties broken deterministically.
 *   - zero-content creators still appear; a tie / no-posts / detached account
 *     are all handled.
 *   - NO money field on any row (viewer OR peers).
 *
 * `setPosts` takes a second (`dedup`) row set that only a separate stats read
 * (selecting no `caption`) would receive. The aggregation makes no such read
 * any more; the one-read test feeds it divergent rows to prove that.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import {
  aggregateCampaignCreatorLeaderboard,
  getCampaignCreatorIds,
} from "@/lib/campaigns/creator-leaderboard/aggregate";

const CAMPAIGN = "camp-1";
const VIEWER = "viewer";
const A = "creator-a";
const B = "creator-b";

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

type DedupPost = import("@/lib/org/same-video-rows").SameVideoPostRow;

/** Capture the `where` of each platformPost scan for scope assertions. */
let lastEngagementWhere: Record<string, unknown> | undefined;
let lastDedupWhere: Record<string, unknown> | undefined;

function setPosts(engagement: EngagementPost[], dedup: DedupPost[]): void {
  mockPrisma.platformPost.findMany.mockImplementation(
    (args: { select?: Record<string, unknown>; where?: Record<string, unknown> }) => {
      // Only the drill-down scan selects caption; the shared stats read does not.
      if (args?.select?.caption) {
        lastEngagementWhere = args.where;
        return Promise.resolve(engagement);
      }
      lastDedupWhere = args.where;
      return Promise.resolve(dedup);
    },
  );
}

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
  lastEngagementWhere = undefined;
  lastDedupWhere = undefined;
});

describe("getCampaignCreatorIds", () => {
  it("returns DISTINCT userIds of LIVE accounts on the campaign", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { userId: A },
      { userId: B },
    ]);
    const ids = await getCampaignCreatorIds(CAMPAIGN);
    expect(ids).toEqual([A, B]);
    expect(mockPrisma.connectedAccount.findMany).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, disconnectedAt: null },
      select: { userId: true },
      distinct: ["userId"],
    });
  });

  it("returns [] for a campaign with no live accounts", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    expect(await getCampaignCreatorIds(CAMPAIGN)).toEqual([]);
  });
});

describe("aggregateCampaignCreatorLeaderboard — metric correctness", () => {
  it("header stats and tiles come from ONE read, so a sync between reads cannot split them", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
    const a1 = post("a1", A, 100);
    // A second read (the old separate stats query) would see a later sync.
    setPosts([a1], [{ ...toDedup(a1), viewCount: 999 }]);
    const [r] = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A], VIEWER);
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
    const [r] = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A], VIEWER);
    expect(r.videoCount).toBe(1);
    expect(r.totalViews).toBe(350);
    expect(r.videos.map((v) => v.views)).toEqual([350]);
    expect(r.videos.reduce((sum, v) => sum + v.views, 0)).toBe(r.totalViews);
    expect(r.avgViews).toBe(350);
  });

  it("returns [] for no creators without querying posts", async () => {
    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [], VIEWER);
    expect(rows).toEqual([]);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("computes total views, de-duped video count (UnifiedVideo), and avg views", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);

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
    const p3 = post("p3", A, 100, { platform: "INSTAGRAM" });
    setPosts([p1, p2, p3], [toDedup(p1, "uv-1"), toDedup(p2, "uv-1"), toDedup(p3)]);

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A], VIEWER);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.totalViews).toBe(400); // best cross-platform copy (300) + standalone (100)
    expect(r.videoCount).toBe(2); // cross-post counts once + standalone
    expect(r.avgViews).toBe(200); // 400 / 2
    expect(r.platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
  });

  it("computes engagement rate = (likes + comments) / views, 0 when no views", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
      { id: B, name: "Bob", image: null },
    ]);
    const a1 = post("a1", A, 1000, { likeCount: 80, commentCount: 20 });
    const b1 = post("b1", B, 0, { platform: "TIKTOK", likeCount: 5, commentCount: 5 });
    setPosts([a1, b1], [toDedup(a1), toDedup(b1)]);

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A, B], VIEWER);
    const alice = rows.find((r) => r.creatorId === A)!;
    const bob = rows.find((r) => r.creatorId === B)!;
    expect(alice.engagementRate).toBeCloseTo(0.1, 6); // 100 / 1000
    expect(bob.engagementRate).toBe(0); // 0 views → 0, not NaN
    expect(Number.isNaN(bob.engagementRate)).toBe(false);
  });

  it("includes zero-content creators (a participant with no posts still renders)", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
      { id: B, name: "Newbie", image: null },
    ]);
    const a1 = post("a1", A, 500);
    setPosts([a1], [toDedup(a1)]);

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A, B], VIEWER);
    expect(rows).toHaveLength(2);
    const newbie = rows.find((r) => r.creatorId === B)!;
    expect(newbie.totalViews).toBe(0);
    expect(newbie.videoCount).toBe(0);
    expect(newbie.avgViews).toBe(0);
    expect(newbie.engagementRate).toBe(0);
    expect(newbie.videos).toEqual([]);
    expect(newbie.platforms).toEqual([]);
    expect(newbie.rank).toBe(2); // lower views → lower rank
  });

  it("flags the viewer's row and ranks by views desc", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: A, name: "Alice", image: null },
      { id: B, name: "Bob", image: null },
    ]);
    const pa = post("a1", A, 900);
    const pv = post("v1", VIEWER, 500);
    const pb = post("b1", B, 100);
    setPosts([pa, pv, pb], [toDedup(pa), toDedup(pv), toDedup(pb)]);

    const rows = await aggregateCampaignCreatorLeaderboard(
      CAMPAIGN,
      [VIEWER, A, B],
      VIEWER,
    );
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
    // Both 1000 total views; B has 2 videos, A has 1 → B ranks first.
    const a1 = post("a1", A, 1000);
    const b1 = post("b1", B, 600, { postedAt: new Date("2026-01-01") });
    const b2 = post("b2", B, 400, { postedAt: new Date("2026-01-02") });
    setPosts(
      [a1, b1, b2],
      [toDedup(a1, "uv-a"), toDedup(b1, "uv-b1"), toDedup(b2, "uv-b2")],
    );

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A, B], VIEWER);
    expect(rows.map((r) => r.creatorId)).toEqual([B, A]);
    expect(rows[0].videoCount).toBe(2);
    expect(rows[1].videoCount).toBe(1);
  });

  it("breaks a full tie (same views AND videoCount) on name asc", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Zoe", image: null },
      { id: B, name: "Abe", image: null },
    ]);
    const a1 = post("a1", A, 500);
    const b1 = post("b1", B, 500);
    setPosts([a1, b1], [toDedup(a1), toDedup(b1)]);

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A, B], VIEWER);
    // Abe < Zoe alphabetically → Abe (B) first.
    expect(rows.map((r) => r.creatorId)).toEqual([B, A]);
    expect(rows.map((r) => r.rank)).toEqual([1, 2]);
  });

  it("owner case 505/11/1 + 662/4/0: the cross-post row shows 662 / 11 / 1, never sums", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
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

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A], VIEWER);
    expect(rows[0].videos).toHaveLength(1);
    const v = rows[0].videos[0];
    expect(v.id).toBe("yt"); // most-viewed copy represents the video
    expect(v.views).toBe(662);
    expect(v.likes).toBe(11);
    expect(v.comments).toBe(1);
    expect(v.engagementRate).toBeCloseTo(12 / 662, 6);
  });

  it("orders each creator's drill-down videos newest-first with per-video engagement", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
    const old = post("old", A, 1000, {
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

    const rows = await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A], VIEWER);
    const vids = rows[0].videos;
    expect(vids.map((v) => v.id)).toEqual(["new", "old"]); // newest first
    const oldVid = vids.find((v) => v.id === "old")!;
    expect(oldVid.engagementRate).toBeCloseTo(0.1, 6); // (50+50)/1000
    // Thumbnail routes through the self-heal /api/thumbnail proxy (keyed by the
    // PlatformPost id) — never the raw expiring CDN URL.
    expect(oldVid.thumbnailUrl).toBe(
      "/api/thumbnail?id=old&type=PLATFORM_POST",
    );
    const newVid = vids.find((v) => v.id === "new")!;
    expect(newVid.engagementRate).toBe(0);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// SECURITY / SCOPE
// ───────────────────────────────────────────────────────────────────────────
describe("aggregateCampaignCreatorLeaderboard — scope + money", () => {
  it("scopes the ONE platformPost read to this campaign's accounts", async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: A, name: "Alice", image: null }]);
    const a1 = post("a1", A, 100);
    setPosts([a1], [toDedup(a1)]);

    await aggregateCampaignCreatorLeaderboard(CAMPAIGN, [A], VIEWER);

    // Stats and tiles come from one scan: connectedAccount filtered by
    // campaignId + live + this creator set.
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
    const eng = lastEngagementWhere as {
      connectedAccount: { campaignId: string; disconnectedAt: null; userId: { in: string[] } };
    };
    expect(eng.connectedAccount.campaignId).toBe(CAMPAIGN);
    expect(eng.connectedAccount.disconnectedAt).toBe(null);
    expect(eng.connectedAccount.userId.in).toEqual([A]);
    // Brand scope must NOT be applied (that would leak the brand's other campaigns).
    expect((eng.connectedAccount as { campaign?: unknown }).campaign).toBeUndefined();
  });

  it("emits NO money field on any row (viewer or peers)", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: A, name: "Alice", image: null },
    ]);
    const v1 = post("v1", VIEWER, 200, { likeCount: 1, commentCount: 1 });
    const a1 = post("a1", A, 100, { likeCount: 1, commentCount: 1 });
    setPosts([v1, a1], [toDedup(v1), toDedup(a1)]);

    const rows = await aggregateCampaignCreatorLeaderboard(
      CAMPAIGN,
      [VIEWER, A],
      VIEWER,
    );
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
    for (const frag of [
      "earning",
      "pay",
      "payout",
      "amount",
      "revenue",
      "bonus",
      "money",
      "paid",
      "price",
    ]) {
      for (const k of keys) {
        expect(k.includes(frag), `money key "${k}" leaked`).toBe(false);
      }
    }
  });
});
