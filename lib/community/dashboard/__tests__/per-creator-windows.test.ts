import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { aggregateTopVideos, resolveRangeWindow } from "@/lib/community/dashboard/content";
import {
  lastLocalDays,
  loadDailyTargetCalendar,
  loadPostedInLastDays,
  readDaysDone,
} from "@/lib/org/daily-target-calendar";
import { zonedDayWindow } from "@/lib/targets/daily-target";

const timeZone = "America/Toronto";
const now = new Date("2026-11-05T07:00:00Z");
const gate = { orgId: "org", orgKind: "COMMUNITY" as const };
function row(id: string, at: string | null, views = 10, unifiedVideoId: string | null = null, deal: string | null = null) {
  return {
    id, platformPostId: id, platform: "TIKTOK", mediaUrl: null, permalinkUrl: null, mediaType: "VIDEO",
    caption: null, viewCount: views, likeCount: 0, commentCount: 0, shareCount: 0,
    savedCount: 0, postedAt: at === null ? null : new Date(at), connectedAccountId: `acc-${id}`,
    connectedAccount: { userId: "creator", username: "creator", campaignId: deal },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
    scheduledPostTarget: null, facebookCrosspostTarget: null,
    excludeFromEarnings: false, markedIrrelevantAt: null,
    manualEarningsOverride: null, paymentPerVideoSnapshot: null,
  };
}
const aggregate = (query: Parameters<typeof aggregateTopVideos>[2]) =>
  aggregateTopVideos(["creator"], [{ creatorId: "creator", name: null }], query);

type FakeRow = ReturnType<typeof row>;
type FakeWhere = {
  postedAt?: { gte?: Date; lt?: Date; lte?: Date };
  mediaType?: { in: string[] };
  unifiedVideoLink?: { unifiedVideoId: { in: string[] } };
};
/** A findMany that honours the date, media-type and UnifiedVideo filters the reads send. */
function serve(rows: FakeRow[]) {
  db.platformPost.findMany.mockImplementation(async ({ where = {} }: { where?: FakeWhere }) =>
    rows.filter((r) => {
      const p = where.postedAt;
      if (p) {
        if (!r.postedAt) return false;
        if (p.gte && r.postedAt < p.gte) return false;
        if (p.lt && r.postedAt >= p.lt) return false;
        if (p.lte && r.postedAt > p.lte) return false;
      }
      if (where.mediaType && !where.mediaType.in.includes(r.mediaType)) return false;
      const uv = where.unifiedVideoLink?.unifiedVideoId.in;
      if (uv && !(r.unifiedVideoLink && uv.includes(r.unifiedVideoLink.unifiedVideoId))) return false;
      return true;
    }),
  );
}
const monthPosted = async (month: string, at: Date) =>
  (await loadDailyTargetCalendar(gate, "creator", month, at)).days.reduce((n, d) => n + d.posted, 0);
async function cells(days: string[], at: Date) {
  let n = 0;
  for (const month of new Set(days.map((d) => d.slice(0, 7)))) {
    const cal = await loadDailyTargetCalendar(gate, "creator", month, at);
    for (const d of cal.days) if (days.includes(d.date)) n += d.posted;
  }
  return n;
}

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
    serve(rows);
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

  it("pins the ISO-datetime custom bound to its local day", () => {
    expect(resolveRangeWindow("custom", { start: "2026-11-03T02:00:00Z", end: "2026-11-03T02:00:00Z", timeZone })).toEqual({
      gte: zonedDayWindow("2026-11-02", timeZone).start,
      lte: new Date(zonedDayWindow("2026-11-02", timeZone).end.getTime() - 1),
    });
  });

  it("treats an impossible custom day as invalid instead of rolling it into March", () => {
    for (const tz of [undefined, timeZone]) {
      expect(resolveRangeWindow("custom", { start: "2026-02-30", end: "2026-02-31", timeZone: tz })).toEqual({
        gte: undefined, lte: undefined,
      });
      expect(resolveRangeWindow("custom", { start: "2026-02-30T00:00:00Z", end: "2026-03-01", timeZone: tz }).gte).toBeUndefined();
      expect(resolveRangeWindow("custom", { start: "2028-02-29", end: "2028-02-29", timeZone: tz }).gte).toBeInstanceOf(Date);
    }
  });

  it("zoned `all` keeps a video with no postedAt; zoned day/week/month/custom drop it", async () => {
    serve([row("undated", null), row("today", "2026-11-05T06:00:00Z")]);
    const ids = async (q: Partial<Parameters<typeof aggregateTopVideos>[2]>) =>
      (await aggregate({ range: "all", perCreator: true, now, timeZone, ...q })).videos.map((v) => v.postId).sort();
    expect(await ids({ range: "all" })).toEqual(["today", "undated"]);
    for (const range of ["day", "week", "month"] as const) expect(await ids({ range })).toEqual(["today"]);
    expect(await ids({ range: "custom", start: "2026-11-01", end: "2026-11-05" })).toEqual(["today"]);
  });
});

describe("one date per video, whatever the read window", () => {
  it("dates a video by its best copy even when that copy is outside the 7d read (Toronto, Nov 15)", async () => {
    const at = new Date("2026-11-15T17:00:00Z");
    serve([row("a", "2026-11-04T16:00:00Z", 1000, "u"), row("b", "2026-11-10T16:00:00Z", 10, "u")]);
    const days = lastLocalDays("2026-11-15", 7);
    expect(await loadPostedInLastDays(gate, "creator", at)).toBe(0);
    expect(await cells(days, at)).toBe(0);
    expect((await aggregate({ range: "week", perCreator: true, now: at, timeZone })).total).toBe(0);
    const nov = await loadDailyTargetCalendar(gate, "creator", "2026-11", at);
    expect(nov.days.find((d) => d.date === "2026-11-04")!.posted).toBe(1);
  });

  it("keeps the 7d count equal to the cells when the best copy is five days before the week", async () => {
    serve([row("s", "2026-10-25T16:00:00Z", 100, "u"), row("r", "2026-10-30T16:00:00Z", 10, "u")]);
    expect(await loadPostedInLastDays(gate, "creator", now)).toBe(0);
    expect(await cells(lastLocalDays("2026-11-05", 7), now)).toBe(0);
  });

  it("counts an Oct 28 / Nov 1 video once across the two months", async () => {
    serve([row("s", "2026-10-28T16:00:00Z", 100, "u"), row("r", "2026-11-01T16:00:00Z", 10, "u")]);
    expect(await monthPosted("2026-10", now)).toBe(1);
    expect(await monthPosted("2026-11", now)).toBe(0);
  });

  it("counts an Aug 27 / Aug 31 / Sep 2 video once, on Aug 27", async () => {
    const at = new Date("2026-09-20T17:00:00Z");
    serve([
      row("x", "2026-08-27T16:00:00Z", 100, "u"),
      row("y", "2026-08-31T16:00:00Z", 10, "u"),
      row("z", "2026-09-02T16:00:00Z", 50, "u"),
    ]);
    const aug = await loadDailyTargetCalendar(gate, "creator", "2026-08", at);
    expect(aug.days.find((d) => d.date === "2026-08-27")!.posted).toBe(1);
    expect(await monthPosted("2026-08", at)).toBe(1);
    expect(await monthPosted("2026-09", at)).toBe(0);
  });

  it("readDaysDone lists only videos dated on a requested day, never the padding", async () => {
    serve([
      row("pad-before", "2026-11-01T16:00:00Z"),
      row("in", "2026-11-03T16:00:00Z"),
      row("pad-after", "2026-11-06T16:00:00Z"),
    ]);
    const list = await readDaysDone({ lens: {}, timeZone, deals: [] }, ["2026-11-02", "2026-11-03", "2026-11-04"], now);
    expect(list.map((v) => v.best?.id)).toEqual(["in"]);
    // The padded read did return the padding rows; the filter is what drops them.
    expect(db.platformPost.findMany.mock.calls[0][0].where.postedAt).toEqual({
      gte: zonedDayWindow("2026-10-30", timeZone).start,
      lt: zonedDayWindow("2026-11-07", timeZone).end,
    });
  });
});
