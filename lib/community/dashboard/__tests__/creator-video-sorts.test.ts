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
    connectedAccount: { userId: "solo", username: "h" },
    unifiedVideoLink: s.unified ? { unifiedVideoId: s.unified } : null,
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

  it("rows carry shares, saves and every platform of the de-duped video", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", views: 900, shares: 4, saves: 2, unified: "uv" }),
      post({ id: "yt", platform: "YOUTUBE", views: 100, unified: "uv" }),
      post({ id: "ig", platform: "INSTAGRAM", views: 50, unified: "uv" }),
      post({ id: "solo-fb", platform: "FACEBOOK", views: 10 }),
    ]);
    // 2026-10-23 ruling (review TR-4): the extra fields ride the per-creator routes only.
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all", perCreator: true });
    expect(page.total).toBe(2);
    expect(page.videos[0]).toMatchObject({
      platformPostId: "tt",
      platform: "TIKTOK",
      shares: 4,
      saves: 2,
      platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"],
    });
    expect(page.videos[1].platforms).toEqual(["FACEBOOK"]);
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
