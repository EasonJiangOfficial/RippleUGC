import { describe, expect, it } from "vitest";
import { SAME_VIDEO_SELECT, toSameVideoRow, type SameVideoPostRow } from "@/lib/org/same-video-rows";
import { groupSameVideo } from "@/lib/org/video-group";
import { countMemberViewStats } from "@/lib/brand-view-stats";
import { vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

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

  it.each([false, true])("creator totals equal the Videos card groups (reverse=%s)", (reverse) => {
    const rows = [
      row({ viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      row({ platform: "TIKTOK", platformPostId: "twin", viewCount: 300, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      row({ platform: "TIKTOK", platformPostId: "twin", viewCount: 350 }),
      row({ platform: "FACEBOOK", viewCount: 50, scheduledPostTarget: { scheduledPostId: "scheduled" } }),
      row({ viewCount: 75, facebookCrosspostTarget: { scheduledPostId: "scheduled" } }),
      row({ viewCount: 80, permalinkUrl: "https://www.instagram.com/reel/one/" }),
      row({ viewCount: 90, permalinkUrl: "https://www.instagram.com/reel/one/" }),
      row({ viewCount: 10 }),
    ];
    if (reverse) rows.reverse();
    const groups = groupSameVideo(rows.map(toSameVideoRow));
    const stats = countMemberViewStats(rows).byCreator.get("creator")!;
    expect(groups).toHaveLength(4);
    expect(stats.videosPosted).toBe(groups.length);
    expect(stats.totalViews).toBe(groups.reduce((sum, group) => sum + group.totals.views, 0));
    expect(stats.totalViews).toBe(525);
    expect(stats.allCopiesViews).toBe(755);
  });
});
