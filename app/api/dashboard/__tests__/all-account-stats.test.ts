/**
 * GET /api/dashboard — creator stats must cover the FULL account history of
 * every connected platform, not just posts published through Ripple.
 *
 * Owner requirement (verbatim): "it should reference all vids not just ones
 * posted through ripple, all the stats too". The dashboard's view/like/
 * comment totals and the Posted/Videos counts aggregate PlatformPost (the
 * canonical synced-history store, which includes natively-posted videos) —
 * these tests pin that scope so a refactor can never quietly narrow it to
 * ScheduledPost/PostTarget (Ripple-published only).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  getSiteSettings: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mocks.getSiteSettings(),
}));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/matching/caption-match", () => ({ matchByCaption: vi.fn() }));
vi.mock("@/lib/matching/hash", () => ({ generateHashes: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/refresh-cap", () => ({ claimDailyRefresh: vi.fn() }));

import { GET } from "@/app/api/dashboard/route";
import { isStatsCall, statsRow } from "./stats-row";

const USER_ID = "user-1";

function req() {
  return new NextRequest("http://localhost/api/dashboard");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    error: null,
  });
  mocks.getSiteSettings.mockResolvedValue({
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 0,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "FREE",
    adminRole: null,
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  // Fixture: 2 Ripple-published copies of ONE cross-posted video + 1 NATIVE
  // post (synced from the platform, never touched Ripple) → the stats lane
  // covers all 3 rows, 2 videos. The earnings lane, told apart by its select,
  // stays empty.
  const rows = [
    statsRow({ platform: "YOUTUBE", views: 1000, likes: 80, comments: 20, uv: "uv-1" }),
    statsRow({ platform: "INSTAGRAM", views: 400, likes: 90, comments: 5, uv: "uv-1" }),
    statsRow({ platform: "INSTAGRAM", views: 100, likes: 10, comments: 5, platformPostId: "ig-native-1" }),
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mocks.prisma.platformPost.findMany.mockImplementation((args: any) =>
    Promise.resolve(isStatsCall(args) ? rows : []),
  );
});

describe("GET /api/dashboard — full-account scope", () => {
  it("runs four ScheduledPost counts, and none is an unread all-time PUBLISHED count", async () => {
    // 2026-11-16 audit, finding R3: a fifth count (every PUBLISHED post of the
    // user, no date bound) ran on every load and its result was thrown away;
    // `totalPosted` comes from the stats lane.
    const body = await (await GET(req())).json();

    const wheres = mocks.prisma.scheduledPost.count.mock.calls.map(
      ([args]) => args.where as { status?: string; updatedAt?: unknown },
    );
    expect(wheres).toHaveLength(4);
    expect(wheres.filter((w) => w.status === "PUBLISHED" && w.updatedAt === undefined)).toEqual([]);
    expect(wheres.map((w) => w.status)).toEqual(["SCHEDULED", "PUBLISHED", "PUBLISHED", "FAILED"]);
    expect(body.totalPosted).toBe(2);
  });

  it("totals include posts NOT published via Ripple (PlatformPost stats lane)", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    // Each video once, at its best copy: the cross-post's YouTube 1,000 (not
    // + IG 400) + the native 100. Likes/comments: each video's best copy.
    expect(body.totalViews).toBe(1100);
    expect(body.totalLikes).toBe(100);
    expect(body.totalComments).toBe(25);
    // Per-platform views keep each platform's own copy.
    expect(body.youtubeViews).toBe(1000);
    expect(body.instagramViews).toBe(500);
    // Posted/Videos = unique videos across the WHOLE synced history
    // (grouped + ungrouped), not the Ripple publish counter.
    expect(body.totalPosted).toBe(2);
    expect(body.platformPostCount).toBe(2);
  });

  it("a Post for Me twin (one TikTok media on two live accounts) counts once, at its higher copy", async () => {
    const twins = [
      statsRow({ platform: "TIKTOK", views: 900, likes: 9, platformPostId: "tt-twin" }),
      statsRow({ platform: "TIKTOK", views: 700, likes: 12, platformPostId: "tt-twin" }),
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mocks.prisma.platformPost.findMany.mockImplementation((args: any) =>
      Promise.resolve(isStatsCall(args) ? twins : []),
    );
    const body = await (await GET(req())).json();
    expect(body.totalPosted).toBe(1);
    expect(body.totalViews).toBe(900);
    expect(body.tiktokViews).toBe(900);
    // A twin is one clip: its figures are the most-viewed copy's (groupSameVideo).
    expect(body.totalLikes).toBe(9);
  });

  it("a permalink rail pair (two post ids, one TikTok clip) counts once in the per-platform views", async () => {
    const link = "https://www.tiktok.com/@ripple/video/7400000000000000001";
    const pair = [
      { ...statsRow({ platform: "TIKTOK", views: 900, platformPostId: "pfm-1" }), permalinkUrl: link },
      { ...statsRow({ platform: "TIKTOK", views: 850, platformPostId: "outstand-1" }), permalinkUrl: link },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mocks.prisma.platformPost.findMany.mockImplementation((args: any) =>
      Promise.resolve(isStatsCall(args) ? pair : []),
    );
    const body = await (await GET(req())).json();
    expect(body.totalPosted).toBe(1);
    expect(body.totalViews).toBe(900);
    expect(body.tiktokViews).toBe(900);
  });

  it("the stats scope is the creator's connected accounts only — no Ripple-publication filter", async () => {
    await GET(req());

    const [aggArgs] = mocks.prisma.platformPost.findMany.mock.calls.find(([a]) =>
      isStatsCall(a),
    ) as [{ where: Record<string, unknown> }];
    expect(aggArgs.where).toEqual({
      connectedAccount: { userId: USER_ID, disconnectedAt: null },
    });
    // Explicitly: nothing narrows the totals to Ripple-published posts.
    expect(JSON.stringify(aggArgs.where)).not.toContain("scheduledPostTarget");
    expect(JSON.stringify(aggArgs.where)).not.toContain("campaignId");
  });
});
