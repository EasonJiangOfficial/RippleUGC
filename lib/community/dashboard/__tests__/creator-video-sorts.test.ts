/**
 * Contract D: the per-creator top-videos sorts (likes/comments/shares/saves),
 * the extra row fields (shares, saves, platforms), and the pin that the
 * DASHBOARD top-videos routes keep `views | recent` with an unchanged order.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (id: string, type: string, url: string | null) =>
    url ? `heal:${type}:${id}` : null,
}));

import { aggregateTopVideos } from "@/lib/community/dashboard/content";
import type {
  CreatorVideosSort,
  DashboardPlatform,
} from "@/lib/community/dashboard-types";

interface Stub {
  id: string;
  platform?: DashboardPlatform;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  at?: string;
  unified?: string;
  /** The posting account's UGC deal (per-creator read only). */
  deal?: string;
  /** The Ripple scheduled post this row went out through. */
  sched?: string;
}
function post(s: Stub) {
  return {
    id: s.id,
    platformPostId: s.id,
    platform: s.platform ?? "INSTAGRAM",
    mediaUrl: null,
    permalinkUrl: null,
    caption: null,
    viewCount: s.views ?? 0,
    likeCount: s.likes ?? 0,
    commentCount: s.comments ?? 0,
    shareCount: s.shares ?? 0,
    savedCount: s.saves ?? 0,
    postedAt: new Date(s.at ?? "2026-01-01T00:00:00Z"),
    connectedAccountId: `acc-${s.platform ?? "INSTAGRAM"}`,
    connectedAccount: { userId: "solo", username: "h", campaignId: s.deal ?? null },
    unifiedVideoLink: s.unified ? { unifiedVideoId: s.unified } : null,
    scheduledPostTarget: s.sched ? { scheduledPostId: s.sched } : null,
    facebookCrosspostTarget: null,
  };
}
const IDENTS = [{ creatorId: "solo", name: "Solo" }];
const ids = (p: { videos: { platformPostId: string }[] }) =>
  p.videos.map((v) => v.platformPostId);

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("creator video sorts", () => {
  const rows = [
    post({ id: "a", views: 10, likes: 5, comments: 1, shares: 9, saves: 0, at: "2026-01-01T00:00:00Z" }),
    post({ id: "b", views: 20, likes: 50, comments: 7, shares: 1, saves: 4, at: "2026-02-01T00:00:00Z" }),
    post({ id: "c", views: 30, likes: 5, comments: 3, shares: 5, saves: 8, at: "2026-03-01T00:00:00Z" }),
  ];
  const cases: [CreatorVideosSort, string[]][] = [
    ["likes", ["b", "c", "a"]], // c beats a on the likes tie by newer postedAt
    ["comments", ["b", "c", "a"]],
    ["shares", ["a", "c", "b"]],
    ["saves", ["c", "b", "a"]],
    ["views", ["c", "b", "a"]],
    ["recent", ["c", "b", "a"]],
  ];
  it.each(cases)("sort=%s orders %j", async (sort, expected) => {
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort });
    expect(ids(page)).toEqual(expected);
  });

  it("ties on metric AND postedAt break by post id asc", async () => {
    const when = "2026-04-01T00:00:00Z";
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "z", likes: 3, at: when }),
      post({ id: "m", likes: 3, at: when }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort: "likes" });
    expect(ids(page)).toEqual(["m", "z"]);
  });

  // Contract D: the per-creator default sorts tie-break on the ROW id too. Two
  // de-duped rows on different platforms can share an external platformPostId,
  // so platformPostId alone is not a total order and offset paging could repeat
  // or skip a tile. Input order is reversed between runs to prove it is total.
  it.each(["views", "recent"] as const)(
    "perCreator: sort=%s breaks a full tie on PlatformPost id asc, whatever the input order",
    async (sort) => {
      const when = "2026-04-01T00:00:00Z";
      const twin = (id: string, platform: DashboardPlatform) => ({
        ...post({ id, platform, views: 7, at: when }),
        platformPostId: "same-ext",
      });
      const r1 = twin("r1", "INSTAGRAM");
      const r2 = twin("r2", "FACEBOOK");
      for (const input of [[r2, r1], [r1, r2]]) {
        mockPrisma.platformPost.findMany.mockResolvedValue(input);
        const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort, perCreator: true });
        expect(page.videos.map((v) => v.postId)).toEqual(["r1", "r2"]);
      }
    },
  );

  it.each([
    "app/api/community/creators/[id]/top-videos/route.ts",
    "app/api/brand/creators/[id]/top-videos/route.ts",
  ])("%s opts into the per-creator contract", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    expect(src).toContain("perCreator: true");
  });

  // MOVED to the 2026-10-28 ruling (owner: "each block should be data from all
  // the different platforms the video was posted on"). Was: the row carried
  // the representative TikTok copy's own counts (views 900, shares 4, saves 2).
  // Now the row carries the VIDEO's figures. MOVED again 2026-11-03 (owner:
  // "for views on a vid dont combine them it should be the max out of teh
  // platfroms"): each count is the BEST platform's, never the sum. Views
  // max(900, 100, 50), shares max over the platforms that report them (TT 4,
  // IG 0; YouTube reports none), saves from Instagram only (TikTok and YouTube
  // report none), and a YouTube-only video reads null for both.
  it("rows carry the video's best-platform figures, shares, saves and every platform", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", views: 900, likes: 9, comments: 3, shares: 4, saves: 2, unified: "uv" }),
      post({ id: "yt", platform: "YOUTUBE", views: 100, likes: 1, unified: "uv" }),
      post({ id: "ig", platform: "INSTAGRAM", views: 50, likes: 5, comments: 1, unified: "uv" }),
      post({ id: "solo-fb", platform: "FACEBOOK", views: 10 }),
      post({ id: "solo-yt", platform: "YOUTUBE", views: 5 }),
    ]);
    // 2026-10-23 ruling (review TR-4): the extra fields ride the per-creator routes only.
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", perCreator: true });
    expect(page.total).toBe(3);
    expect(page.videos[0]).toMatchObject({
      postId: "tt",
      platformPostId: "tt",
      platform: "TIKTOK",
      views: 900,
      likes: 9,
      comments: 3,
      shares: 4,
      saves: 0,
      platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
    });
    expect(page.videos[1].platforms).toEqual(["FACEBOOK"]);
    expect(page.videos[2]).toMatchObject({ platforms: ["YOUTUBE"], shares: null, saves: null });
  });

  it("legs of one Ripple post with no UnifiedVideo are ONE tile (the scheduled-post edge)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "ig", platform: "INSTAGRAM", views: 10, sched: "sp-1" }),
      post({ id: "tt", platform: "TIKTOK", views: 30, sched: "sp-1" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", perCreator: true });
    expect(page.total).toBe(1);
    expect(page.videos[0]).toMatchObject({ postId: "tt", views: 30, platforms: ["INSTAGRAM", "TIKTOK"] });
  });

  it("Newest orders videos by the date they were FIRST posted, across copies", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Video A: first on Instagram Mar 1, re-posted to TikTok May 1.
      post({ id: "a-ig", views: 5, unified: "uv-a", at: "2026-03-01T00:00:00Z" }),
      post({ id: "a-tt", platform: "TIKTOK", views: 50, unified: "uv-a", at: "2026-05-01T00:00:00Z" }),
      // Video B: posted once, Apr 1.
      post({ id: "b", views: 1, at: "2026-04-01T00:00:00Z" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort: "recent", perCreator: true });
    expect(page.videos.map((v) => v.postId)).toEqual(["b", "a-tt"]);
    expect(page.videos[1].postedAt).toBe("2026-03-01T00:00:00.000Z");
  });

  it("a video is in the range when ANY copy is, and it keeps its best copy's counts", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "old-ig", views: 500, unified: "uv", at: "2026-01-01T00:00:00Z" }),
      post({ id: "new-tt", platform: "TIKTOK", views: 7, unified: "uv", at: "2026-06-09T00:00:00Z" }),
      post({ id: "stale", views: 9, at: "2026-01-02T00:00:00Z" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, {
      range: "week",
      perCreator: true,
      now: new Date("2026-06-10T00:00:00Z"),
    });
    // The read itself is undated: the window applies to whole videos.
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.postedAt).toBeUndefined();
    expect(page.total).toBe(1);
    expect(page.videos[0]).toMatchObject({ postId: "old-ig", views: 500 });
  });

  it("campaignId lists a video under each member deal without changing its figures", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "a-ig", views: 900, unified: "uv-a", deal: "deal-1" }),
      post({ id: "a-tt", platform: "TIKTOK", views: 10, unified: "uv-a", deal: "deal-2" }),
      post({ id: "b", views: 50, deal: "deal-2" }),
    ]);
    const one = await aggregateTopVideos(["solo"], IDENTS, { range: "all", perCreator: true, campaignId: "deal-1" });
    expect(one.videos.map((v) => [v.postId, v.views])).toEqual([["a-ig", 900]]);
    const two = await aggregateTopVideos(["solo"], IDENTS, { range: "all", perCreator: true, campaignId: "deal-2" });
    expect(two.videos.map((v) => [v.postId, v.views])).toEqual([["a-ig", 900], ["b", 50]]);
    // The deal never narrows the read; it filters whole videos after grouping.
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.connectedAccount.campaignId).toBeUndefined();
  });

  it("pages over videos in a total order: two pages never repeat or skip a tile", async () => {
    const at = "2026-04-01T00:00:00Z";
    const rows = [
      post({ id: "v1-ig", views: 10, sched: "s1", at }),
      post({ id: "v1-tt", platform: "TIKTOK", views: 10, sched: "s1", at }),
      post({ id: "v2", views: 20, at }),
      post({ id: "v3", views: 20, at }),
      post({ id: "v4", views: 5, at: "2026-05-01T00:00:00Z" }),
      post({ id: "v5", views: 5, at }),
    ];
    for (const input of [rows, [...rows].reverse()]) {
      mockPrisma.platformPost.findMany.mockResolvedValue(input);
      const p1 = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort: "views", perCreator: true, limit: 3 });
      const p2 = await aggregateTopVideos(["solo"], IDENTS, {
        range: "all",
        sort: "views",
        perCreator: true,
        limit: 3,
        offset: p1.nextOffset ?? 0,
      });
      expect(p1.total).toBe(5);
      expect(p1.nextOffset).toBe(3);
      expect(p2.nextOffset).toBeNull();
      // v1's best platform is 10 (never the 20 sum), so it ranks under v2/v3.
      expect([...p1.videos, ...p2.videos].map((v) => v.postId)).toEqual(["v2", "v3", "v1-tt", "v4", "v5"]);
    }
  });

  it("sort=views ranks a cross-posted video by its best platform, never the sum", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "x-tt", platform: "TIKTOK", views: 505, likes: 11, comments: 1, unified: "uv-x" }),
      post({ id: "x-yt", platform: "YOUTUBE", views: 662, likes: 4, unified: "uv-x" }),
      post({ id: "solo", views: 1000 }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort: "views", perCreator: true });
    // Summed, x would be 1,167 and lead; its best platform is 662.
    expect(page.videos.map((v) => [v.postId, v.views, v.likes, v.comments])).toEqual([
      ["solo", 1000, 0, 0],
      ["x-yt", 662, 11, 1],
    ]);
  });
});

describe("dashboard routes stay views|recent with an unchanged order", () => {
  it("views/recent order is pinned (incl. view and date ties)", async () => {
    const tie = "2026-05-01T00:00:00Z";
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "b", views: 100, at: tie, likes: 99 }),
      post({ id: "a", views: 100, at: tie, likes: 1 }),
      post({ id: "new", views: 5, at: "2026-06-01T00:00:00Z", likes: 500 }),
      post({ id: "old", views: 100, at: "2026-01-01T00:00:00Z" }),
    ]);
    const views = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort: "views" });
    expect(ids(views)).toEqual(["a", "b", "old", "new"]);
    const recent = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort: "recent" });
    expect(ids(recent)).toEqual(["new", "a", "b", "old"]);
  });

  it("without perCreator a row carries no shares / saves / platforms keys (dashboard payload unchanged)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", views: 900, shares: 4, saves: 2, unified: "uv" }),
      post({ id: "yt", platform: "YOUTUBE", views: 100, unified: "uv" }),
    ]);
    for (const sort of ["views", "recent"] as const) {
      const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", sort });
      expect(Object.keys(page.videos[0]).sort()).toEqual(
        [
          "postId", "platformPostId", "platform", "thumbnailUrl", "permalinkUrl", "caption",
          "views", "likes", "comments", "creatorId", "creatorName", "username", "creatorEmail", "postedAt",
        ].sort(),
      );
    }
  });

  it.each([
    "app/api/brand/top-videos/route.ts",
    "app/api/community/top-videos/route.ts",
    "app/api/dashboard/top-videos/route.ts",
  ])("%s still only accepts views|recent", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    expect(src).toContain('z.enum(["views", "recent"])');
    expect(src).not.toMatch(/"likes"|"shares"|"saves"/);
  });
});
