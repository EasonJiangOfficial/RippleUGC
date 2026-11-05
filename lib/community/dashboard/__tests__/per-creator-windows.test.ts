import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { aggregateTopVideos, resolveRangeWindow } from "@/lib/community/dashboard/content";
import { loadPostedInLastDays } from "@/lib/org/daily-target-calendar";
import { zonedDayWindow } from "@/lib/targets/daily-target";

const timeZone = "America/Toronto";
const now = new Date("2026-11-05T07:00:00Z");
const gate = { orgId: "org", orgKind: "COMMUNITY" as const };
function row(id: string, at: string, views = 10, unifiedVideoId: string | null = null, deal: string | null = null) {
  return {
    id, platformPostId: id, platform: "TIKTOK", mediaUrl: null, permalinkUrl: null,
    caption: null, viewCount: views, likeCount: 0, commentCount: 0, shareCount: 0,
    savedCount: 0, postedAt: new Date(at), connectedAccountId: `acc-${id}`,
    connectedAccount: { userId: "creator", username: "creator", campaignId: deal },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    excludeFromEarnings: false, markedIrrelevantAt: null,
    manualEarningsOverride: null, paymentPerVideoSnapshot: null,
  };
}
const aggregate = (query: Parameters<typeof aggregateTopVideos>[2]) =>
  aggregateTopVideos(["creator"], [{ creatorId: "creator", name: null }], query);

beforeEach(() => {
  vi.clearAllMocks();
  db.user.findUnique.mockResolvedValue({ timezone: timeZone, driveWatchFolders: [] });
  db.campaign.findMany.mockResolvedValue([]);
  db.scheduledPost.findMany.mockResolvedValue([]);
});

describe("creator local-day windows", () => {
  it("uses today and the last 7 / 30 local days including today", () => {
    for (const [range, first] of [["day", "2026-11-05"], ["week", "2026-10-30"], ["month", "2026-10-07"]] as const) {
      expect(resolveRangeWindow(range, { now, timeZone })).toEqual({
        gte: zonedDayWindow(first, timeZone).start,
        lte: new Date(zonedDayWindow("2026-11-05", timeZone).end.getTime() - 1),
      });
    }
    expect(resolveRangeWindow("all", { now, timeZone })).toEqual({});
  });

  it("bounds a custom Toronto day in EST and the 25-hour DST day", () => {
    expect(resolveRangeWindow("custom", { start: "2026-11-02", end: "2026-11-02", timeZone })).toEqual({
      gte: new Date("2026-11-02T05:00:00Z"), lte: new Date("2026-11-03T04:59:59.999Z"),
    });
    const window = resolveRangeWindow("custom", { start: "2026-11-01", end: "2026-11-01", timeZone });
    const day = zonedDayWindow("2026-11-01", timeZone);
    expect(window).toEqual({ gte: day.start, lte: new Date(day.end.getTime() - 1) });
    expect(window.lte!.getTime() - window.gte!.getTime() + 1).toBe(25 * 3_600_000);
  });

  it("keeps the trailing and UTC custom windows when no zone is supplied", () => {
    for (const [range, days] of [["day", 1], ["week", 7], ["month", 30]] as const) {
      expect(resolveRangeWindow(range, { now })).toEqual({ gte: new Date(now.getTime() - days * 86_400_000) });
    }
    expect(resolveRangeWindow("custom", { start: "2026-11-02", end: "2026-11-02" })).toEqual({
      gte: new Date("2026-11-02T00:00:00Z"), lte: new Date("2026-11-02T23:59:59.999Z"),
    });
  });

  it("dates videos by their representative and agrees with the 7d calendar count", async () => {
    const rows = [
      row("first-in", "2026-10-30T04:00:00Z"),
      row("last-in", "2026-11-06T04:59:59.999Z"),
      row("before", "2026-10-30T03:59:59.999Z"),
      row("after", "2026-11-06T05:00:00Z"),
      row("old-best", "2026-10-29T15:00:00Z", 100, "old"),
      row("new-copy", "2026-11-02T15:00:00Z", 5, "old"),
      row("new-best", "2026-11-02T16:00:00Z", 100, "new"),
      row("old-copy", "2026-10-29T16:00:00Z", 5, "new"),
    ];
    db.platformPost.findMany.mockResolvedValue(rows);
    const page = await aggregate({ range: "week", perCreator: true, now, timeZone });
    expect(page.videos.map((v) => v.postId).sort()).toEqual(["first-in", "last-in", "new-best"]);
    expect(page.total).toBe(await loadPostedInLastDays(gate, "creator", now));
  });

  it("does not apply local-day behavior to a dashboard query carrying a zone", async () => {
    db.platformPost.findMany.mockResolvedValue([]);
    await aggregate({ range: "week", now, timeZone });
    expect(db.platformPost.findMany.mock.calls[0][0].where.postedAt).toEqual({
      gte: new Date(now.getTime() - 7 * 86_400_000),
    });
  });

  it("keeps a Higgsfield copy even when its no-deal TikTok twin has 2 more views", async () => {
    const bound = row("bound", "2026-11-02T15:00:00Z", 1060, null, "higgsfield");
    const twin = { ...row("twin", "2026-11-02T15:00:00Z", 1062), platformPostId: bound.platformPostId };
    db.platformPost.findMany.mockResolvedValue([bound, twin]);
    const page = await aggregate({ range: "all", perCreator: true, campaignId: "higgsfield" });
    expect(page.total).toBe(1);
    expect(page.videos[0]).toMatchObject({ postId: "twin", views: 1062 });
  });
});
