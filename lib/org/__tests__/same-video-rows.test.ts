import { describe, expect, it } from "vitest";
import { SAME_VIDEO_SELECT, toSameVideoRow, type SameVideoPostRow } from "@/lib/org/same-video-rows";
import { countMemberViewStats } from "@/lib/brand-view-stats";
import { vi } from "vitest";
import { aggregateTopVideos } from "@/lib/community/dashboard/content";

const mockPrisma = vi.hoisted(() => ({ platformPost: { findMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

let nextId = 0;
const row = (overrides: Partial<SameVideoPostRow> = {}): SameVideoPostRow => ({
  id: `row-${++nextId}`, platformPostId: `post-${nextId}`, platform: "INSTAGRAM",
  permalinkUrl: null, connectedAccountId: "account", postedAt: null,
  viewCount: null, likeCount: null, commentCount: null, shareCount: null, savedCount: null,
  connectedAccount: { userId: "creator", username: null, campaignId: "deal" },
  unifiedVideoLink: null, scheduledPostTarget: null, facebookCrosspostTarget: null,
  ...overrides,
});

describe("shared same-video rows", () => {
  it("selects every grouping edge and the creator identity", () => {
    expect(SAME_VIDEO_SELECT).toMatchObject({
      id: true, platform: true, platformPostId: true, permalinkUrl: true,
      connectedAccountId: true, connectedAccount: { select: { userId: true, campaignId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
      scheduledPostTarget: { select: { scheduledPostId: true } },
      facebookCrosspostTarget: { select: { scheduledPostId: true } },
    });
  });

  it("normalizes null metrics and flattens direct and Facebook scheduling edges", () => {
    const raw = row({ unifiedVideoLink: { unifiedVideoId: "uv" },
      facebookCrosspostTarget: { scheduledPostId: "facebook-schedule" } });
    expect(toSameVideoRow(raw)).toEqual({
      id: raw.id, platformPostId: raw.platformPostId, platform: "INSTAGRAM", permalinkUrl: null,
      connectedAccountId: "account", campaignId: "deal", postedAt: null,
      viewCount: 0, likeCount: 0, commentCount: 0, shareCount: 0, savedCount: 0,
      unifiedVideoId: "uv", scheduledPostId: "facebook-schedule",
    });
    expect(toSameVideoRow({ ...raw, scheduledPostTarget: { scheduledPostId: "direct" } }).scheduledPostId).toBe("direct");
  });

  it.each([false, true])("creator totals equal the REAL Videos-card tiles (reverse=%s)", async (reverse) => {
    const rows = [
      row({ viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      // Provider twins: only the lower-viewed copy carries the UnifiedVideo link.
      row({ platform: "TIKTOK", platformPostId: "twin", viewCount: 300, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      row({ platform: "TIKTOK", platformPostId: "twin", viewCount: 350 }),
      // A scheduled-post join: direct target + Facebook crosspost leg.
      row({ platform: "FACEBOOK", viewCount: 50, scheduledPostTarget: { scheduledPostId: "scheduled" } }),
      row({ viewCount: 75, facebookCrosspostTarget: { scheduledPostId: "scheduled" } }),
      row({ viewCount: 80, permalinkUrl: "https://www.instagram.com/reel/one/" }),
      row({ viewCount: 90, permalinkUrl: "https://www.instagram.com/reel/one/" }),
      row({ viewCount: 10 }),
    ];
    if (reverse) rows.reverse();
    // The Videos card reads TOP_VIDEOS_SELECT + SAME_VIDEO_SELECT; the extra
    // display columns are all the fake row needs on top of the shared shape.
    mockPrisma.platformPost.findMany.mockResolvedValue(rows.map((r) => ({ ...r, mediaUrl: null, caption: null })));

    const page = await aggregateTopVideos(
      ["creator"], [{ creatorId: "creator", name: "Creator" }],
      { range: "all", perCreator: true, limit: 48 },
    );
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].select).toMatchObject(SAME_VIDEO_SELECT);

    const stats = countMemberViewStats(rows).byCreator.get("creator")!;
    expect(page.total).toBe(4);
    expect(page.videos).toHaveLength(stats.videosPosted);
    expect(page.videos.reduce((sum, v) => sum + v.views, 0)).toBe(stats.totalViews);
    expect(stats.totalViews).toBe(525);
    expect(stats.allCopiesViews).toBe(755);
  });
});
