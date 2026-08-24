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
  // Fixture: 2 Ripple-published posts + 1 NATIVE post (synced from the
  // platform, never touched Ripple) → the aggregate covers all 3.
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 1500, likeCount: 120, commentCount: 30 },
    _count: 3,
  });
  // 1 cross-platform group + 1 ungrouped native post = 2 unique videos.
  mocks.prisma.unifiedVideo.count.mockResolvedValue(1);
  mocks.prisma.platformPost.count.mockResolvedValue(1);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([
    { platform: "YOUTUBE", _sum: { viewCount: 1000 } },
    { platform: "INSTAGRAM", _sum: { viewCount: 500 } },
  ]);
  // The ungrouped unique-video lane is a findMany over the identity columns
  // (a row count would read one post synced under two providers as two
  // videos — lib/platform-post-identity.ts). One ungrouped native post; the
  // earnings lane, selected by shape, stays empty.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mocks.prisma.platformPost.findMany.mockImplementation((args: any) =>
    Promise.resolve(
      args?.select?.excludeFromEarnings
        ? []
        : [{ platform: "INSTAGRAM", platformPostId: "ig-native-1" }],
    ),
  );
});

describe("GET /api/dashboard — full-account scope", () => {
  it("totals include posts NOT published via Ripple (PlatformPost aggregate)", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalViews).toBe(1500);
    expect(body.totalLikes).toBe(120);
    expect(body.totalComments).toBe(30);
    expect(body.youtubeViews).toBe(1000);
    expect(body.instagramViews).toBe(500);
    // Posted/Videos = unique videos across the WHOLE synced history
    // (grouped + ungrouped), not the Ripple publish counter.
    expect(body.totalPosted).toBe(2);
    expect(body.platformPostCount).toBe(2);
  });

  it("the aggregate scope is the creator's connected accounts only — no Ripple-publication filter", async () => {
    await GET(req());

    const [aggArgs] = mocks.prisma.platformPost.aggregate.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    expect(aggArgs.where).toEqual({
      connectedAccount: { userId: USER_ID, disconnectedAt: null },
    });
    // Explicitly: nothing narrows the totals to Ripple-published posts.
    expect(JSON.stringify(aggArgs.where)).not.toContain("scheduledPostTarget");
    expect(JSON.stringify(aggArgs.where)).not.toContain("campaignId");
  });
});
