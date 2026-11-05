/**
 * Tests for lib/brand-view-stats — PlatformPost-sourced view/video aggregation
 * used by the brand + community dashboards.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { platformPost: { findMany: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  aggregateMemberViewStats,
  countMemberViewStats,
  memberViewsByDay,
  type CountablePlatformPost,
} from "@/lib/brand-view-stats";

describe("countMemberViewStats", () => {
  let nextId = 0;
  const completeRow = (overrides: Partial<CountablePlatformPost> = {}): CountablePlatformPost => ({
    id: `row-${++nextId}`, platform: "INSTAGRAM", platformPostId: `post-${nextId}`,
    permalinkUrl: null, connectedAccountId: "account-A", postedAt: null,
    viewCount: 0, likeCount: null, commentCount: null, shareCount: null, savedCount: null,
    connectedAccount: { userId: "A", username: null, campaignId: null },
    unifiedVideoLink: null, scheduledPostTarget: null, facebookCrosspostTarget: null,
    ...overrides,
  });

  it("counts one video at its best copy and retains all copies for CPM", () => {
    const rows = [
      completeRow({ platform: "INSTAGRAM", viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      completeRow({ platform: "TIKTOK", viewCount: 300, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      completeRow({ platform: "FACEBOOK", viewCount: 50, unifiedVideoLink: { unifiedVideoId: "uv" } }),
    ];
    const out = countMemberViewStats(rows);
    expect(out.byCreator.get("A")).toEqual({ videosPosted: 1, totalViews: 300, allCopiesViews: 450 });
    expect(out).toMatchObject({ totalViews: 300, totalVideos: 1, allCopiesViews: 450 });
  });

  it.each([false, true])("keeps duplicate rows' grouping edges in either order (reverse=%s)", (reverse) => {
    const rows = [
      completeRow({ platform: "TIKTOK", platformPostId: "twin", viewCount: 300,
        unifiedVideoLink: { unifiedVideoId: "uv" } }),
      completeRow({ platform: "TIKTOK", platformPostId: "twin", viewCount: 300 }),
      completeRow({ platform: "INSTAGRAM", viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv" } }),
    ];
    if (reverse) rows.reverse();
    expect(countMemberViewStats(rows).byCreator.get("A")).toEqual({ videosPosted: 1, totalViews: 300, allCopiesViews: 400 });
  });

  const row = (userId: string, platformPostId: string, viewCount: number) => ({
    ...completeRow(),
    viewCount,
    platform: "INSTAGRAM",
    platformPostId,
    connectedAccount: { userId, username: null, campaignId: null },
    unifiedVideoLink: null,
  });

  it("collapses a dual-provider duplicate within one creator", () => {
    const out = countMemberViewStats([row("A", "m1", 0), row("A", "m1", 500)]);
    expect(out.byCreator.get("A")).toEqual({ videosPosted: 1, totalViews: 500, allCopiesViews: 500 });
  });

  it("credits a media id two members share to EACH creator, once in the totals", () => {
    // An IG collab synced under both members. Each creator's own detail page
    // counts it, so each roster row must too; the org total is one video.
    const out = countMemberViewStats([row("A", "collab", 900), row("B", "collab", 900)]);
    expect(out.byCreator.get("A")).toEqual({ videosPosted: 1, totalViews: 900, allCopiesViews: 900 });
    expect(out.byCreator.get("B")).toEqual({ videosPosted: 1, totalViews: 900, allCopiesViews: 900 });
    expect(out.totalVideos).toBe(1);
    expect(out.totalViews).toBe(900);
  });
});

let fixtureId = 0;
function pp(
  userId: string,
  viewCount: number | null,
  unifiedVideoId: string | null = null,
  postedAt: Date | null = null,
) {
  return {
    id: `fixture-${++fixtureId}`, platform: "INSTAGRAM", platformPostId: `post-${fixtureId}`,
    permalinkUrl: null, connectedAccountId: `account-${userId}`,
    likeCount: null, commentCount: null, shareCount: null, savedCount: null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    viewCount,
    postedAt,
    connectedAccount: { userId, username: null, campaignId: null },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
  };
}

describe("aggregateMemberViewStats", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns zeros and does NOT query for an empty creator list", async () => {
    const out = await aggregateMemberViewStats([]);
    expect(out.totalViews).toBe(0);
    expect(out.totalVideos).toBe(0);
    expect(out.byCreator.size).toBe(0);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("sums views and counts standalone videos per creator", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("A", 700),
      pp("A", 100),
      pp("B", 50),
      pp("B", null), // null views coalesce to 0, still a video
    ]);
    const out = await aggregateMemberViewStats(["A", "B"]);
    expect(out.byCreator.get("A")).toEqual({ videosPosted: 2, totalViews: 800, allCopiesViews: 800 });
    expect(out.byCreator.get("B")).toEqual({ videosPosted: 2, totalViews: 50, allCopiesViews: 50 });
    expect(out.totalViews).toBe(850);
    expect(out.totalVideos).toBe(4);
  });

  it("counts a cross-platform UnifiedVideo once at its best views", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("A", 1000, "uv1"),
      pp("A", 400, "uv1"),
      pp("A", 50), // standalone
    ]);
    const out = await aggregateMemberViewStats(["A"]);
    expect(out.byCreator.get("A")).toEqual({ videosPosted: 2, totalViews: 1050, allCopiesViews: 1450 });
    expect(out.totalVideos).toBe(2);
    expect(out.totalViews).toBe(1050);
  });

  it("scopes the query to members' active connected accounts (no campaign filter)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await aggregateMemberViewStats(["A", "B"]);
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["A", "B"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(JSON.stringify(where)).not.toContain("campaign");
  });

  it("applies a BRAND scope via connectedAccount.campaign.brandId", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await aggregateMemberViewStats(["A"], undefined, "brand-9");
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.campaign).toEqual({ brandId: "brand-9" });
    // The single-campaign filter is NOT applied when only a brand scope is given.
    expect(where.connectedAccount.campaignId).toBeUndefined();
  });

  it("applies a single-CAMPAIGN scope via connectedAccount.campaignId", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await aggregateMemberViewStats(["A"], undefined, undefined, "camp-7");
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    // Narrow scope: exactly this campaign, never widened to the brand.
    expect(where.connectedAccount.campaignId).toBe("camp-7");
    expect(where.connectedAccount.campaign).toBeUndefined();
  });

  it("applies inclusive since/until postedAt bounds when both are provided", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    const since = new Date("2026-01-01T00:00:00Z");
    const until = new Date("2026-01-31T23:59:59.999Z");
    await aggregateMemberViewStats(["A"], since, "brand-9", undefined, until);
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({ gte: since, lte: until });
  });

  it("uses the same best-copy rule when campaign-scoped", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("A", 1000, "uv1"),
      pp("A", 400, "uv1"), // cross-post of uv1 → 1 video, best views counted
      pp("A", 50), // standalone
    ]);
    const out = await aggregateMemberViewStats(
      ["A"],
      undefined,
      undefined,
      "camp-7",
    );
    expect(out.byCreator.get("A")).toEqual({ videosPosted: 2, totalViews: 1050, allCopiesViews: 1450 });
    expect(out.totalVideos).toBe(2);
    expect(out.totalViews).toBe(1050);
  });
});

describe("memberViewsByDay", () => {
  beforeEach(() => vi.clearAllMocks());

  it("buckets raw views by postedAt day (UTC)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp("A", 100, null, new Date("2026-06-01T10:00:00Z")),
      pp("A", 50, null, new Date("2026-06-01T23:00:00Z")),
      pp("B", 200, null, new Date("2026-06-02T01:00:00Z")),
      pp("B", 5, null, null), // no postedAt → skipped
    ]);
    const byDay = await memberViewsByDay(["A", "B"], new Date("2026-05-01"));
    expect(byDay.get("2026-06-01")).toBe(150);
    expect(byDay.get("2026-06-02")).toBe(200);
    expect(byDay.size).toBe(2);
  });

  it("returns an empty map for no creators", async () => {
    const byDay = await memberViewsByDay([], new Date("2026-05-01"));
    expect(byDay.size).toBe(0);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});
