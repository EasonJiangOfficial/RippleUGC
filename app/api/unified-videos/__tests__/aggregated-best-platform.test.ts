/**
 * GET /api/unified-videos and GET /api/unified-videos/[id]: a cross-posted
 * video's `aggregated` figures are its BEST platform's, never the sum.
 * Owner, 2026-11-03: "for views on a vid dont combine them it should be the
 * max out of teh platfroms". Field names stay `totalViews` etc. for clients.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  unifiedVideo: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ session: {}, userId: "user-1", error: null }),
}));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));

import { GET as listGET } from "../route";
import { GET as detailGET } from "../[id]/route";

function link(id: string, platform: string, viewCount: number, likeCount: number, commentCount: number) {
  return {
    id: `lk-${id}`,
    manualOverride: false,
    platformPost: {
      id,
      platform,
      platformPostId: `ext-${id}`,
      permalinkUrl: null,
      caption: null,
      mediaUrl: null,
      mediaType: "VIDEO",
      viewCount,
      likeCount,
      commentCount,
      postedAt: new Date("2026-11-01T00:00:00Z"),
      markedIrrelevantAt: null,
      markedIrrelevantBy: null,
      connectedAccount: { username: "h", platform, campaignId: "c1" },
    },
  };
}

function uv(links: ReturnType<typeof link>[]) {
  return { id: "uv-1", userId: "user-1", label: null, videoId: null, createdAt: new Date("2026-11-01T00:00:00Z"), links };
}

const OWNER_CASE = [link("tt", "TIKTOK", 505, 11, 1), link("yt", "YOUTUBE", 662, 4, 0)];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("unified-videos aggregated figures: best platform, never the sum", () => {
  it("list: TikTok 505 + YouTube 662 is 662 / 11 / 1", async () => {
    mockPrisma.unifiedVideo.count.mockResolvedValue(1);
    mockPrisma.unifiedVideo.findMany.mockResolvedValue([uv(OWNER_CASE)]);
    const res = await listGET(new NextRequest("http://localhost/api/unified-videos"));
    const body = await res.json();
    expect(body.items[0].aggregated).toEqual({
      totalViews: 662,
      totalLikes: 11,
      totalComments: 1,
      platformCount: 2,
      postCount: 2,
    });
    // Per-platform rows keep their own numbers.
    expect(body.items[0].platformPosts.map((p: { viewCount: number }) => p.viewCount)).toEqual([505, 662]);
  });

  it("detail: TikTok 505 + YouTube 662 is 662 / 11 / 1", async () => {
    mockPrisma.unifiedVideo.findUnique.mockResolvedValue(uv(OWNER_CASE));
    const res = await detailGET(new NextRequest("http://localhost/api/unified-videos/uv-1"), {
      params: Promise.resolve({ id: "uv-1" }),
    });
    const body = await res.json();
    expect(body.aggregated).toMatchObject({ totalViews: 662, totalLikes: 11, totalComments: 1 });
  });

  it("a single-platform video is unchanged", async () => {
    mockPrisma.unifiedVideo.findUnique.mockResolvedValue(uv([link("ig", "INSTAGRAM", 120, 9, 2)]));
    const res = await detailGET(new NextRequest("http://localhost/api/unified-videos/uv-1"), {
      params: Promise.resolve({ id: "uv-1" }),
    });
    expect((await res.json()).aggregated).toMatchObject({ totalViews: 120, totalLikes: 9, totalComments: 2 });
  });

  it("a video with no links reads 0, never -Infinity", async () => {
    mockPrisma.unifiedVideo.findUnique.mockResolvedValue(uv([]));
    const res = await detailGET(new NextRequest("http://localhost/api/unified-videos/uv-1"), {
      params: Promise.resolve({ id: "uv-1" }),
    });
    expect((await res.json()).aggregated).toMatchObject({ totalViews: 0, totalLikes: 0, totalComments: 0 });
  });
});
