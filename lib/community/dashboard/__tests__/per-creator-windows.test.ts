import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn(), groupBy: vi.fn() },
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
import { zonedClock, zonedDayWindow } from "@/lib/targets/daily-target";

const timeZone = "America/Toronto";
const now = new Date("2026-11-05T07:00:00Z");
const gate = { orgId: "org", orgKind: "COMMUNITY" as const };
function row(id: string, at: string | null, views = 10, unifiedVideoId: string | null = null, deal: string | null = null) {
  return {
    id, platformPostId: id, platform: "TIKTOK", mediaUrl: null, permalinkUrl: null as string | null, mediaType: "VIDEO",
    caption: null, viewCount: views, likeCount: 0, commentCount: 0, shareCount: 0,
    savedCount: 0, postedAt: at === null ? null : new Date(at), connectedAccountId: `acc-${id}`,
    connectedAccount: { userId: "creator", username: "creator", campaignId: deal },
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
    scheduledPostTarget: null as { scheduledPostId: string } | null,
    facebookCrosspostTarget: null as { scheduledPostId: string } | null,
    excludeFromEarnings: false, markedIrrelevantAt: null as Date | null,
    manualEarningsOverride: null, paymentPerVideoSnapshot: null,
  };
}
type EdgeOpt = {
  uv?: string | null; sp?: string | null; acct?: string; permalink?: string | null; ppid?: string;
  platform?: string; excluded?: boolean; irrelevant?: boolean;
};
/** A row with the edges `listDoneVideos` joins on: UnifiedVideo, Ripple post, rail permalink. */
function edgeRow(id: string, at: string, views: number, o: EdgeOpt = {}) {
  return {
    ...row(id, at, views, o.uv ?? null),
    platform: o.platform ?? "TIKTOK",
    platformPostId: o.ppid ?? id,
    permalinkUrl: o.permalink ?? null,
    connectedAccountId: o.acct ?? `acc-${id}`,
    scheduledPostTarget: o.sp ? { scheduledPostId: o.sp } : null,
    excludeFromEarnings: o.excluded ?? false,
    markedIrrelevantAt: o.irrelevant ? new Date("2026-11-01T00:00:00Z") : null,
  };
}
const aggregate = (query: Parameters<typeof aggregateTopVideos>[2]) =>
  aggregateTopVideos(["creator"], [{ creatorId: "creator", name: null }], query);

type FakeRow = ReturnType<typeof row>;
type FakePost = {
  id: string; campaignId: string | null; status: string; scheduledAt: Date;
  targets: {
    connectedAccountId: string; platformPostId: string | null; publishedAt: Date | null;
    platformPost: { id: string } | null; facebookCrosspostPlatformPost: { id: string } | null;
  }[];
};
type Win = { gte?: Date; lt?: Date; lte?: Date };
const inWin = (d: Date | null, p?: Win) =>
  !p || (d !== null && (!p.gte || d >= p.gte) && (!p.lt || d < p.lt) && (!p.lte || d <= p.lte));
/* eslint-disable @typescript-eslint/no-explicit-any */
/** The PlatformPost filters the reads send, applied for real (the lens is the whole fixture). */
function rowMatches(r: FakeRow, w: any = {}): boolean {
  if (w.OR && !w.OR.some((o: any) => rowMatches(r, o))) return false;
  if (w.id?.in && !w.id.in.includes(r.id)) return false;
  if (typeof w.connectedAccountId === "string" && r.connectedAccountId !== w.connectedAccountId) return false;
  if (w.connectedAccountId?.in && !w.connectedAccountId.in.includes(r.connectedAccountId)) return false;
  if (w.platform !== undefined && r.platform !== w.platform) return false;
  if (w.platformPostId !== undefined && r.platformPostId !== w.platformPostId) return false;
  if (w.permalinkUrl?.contains && !(r.permalinkUrl ?? "").includes(w.permalinkUrl.contains)) return false;
  if (!inWin(r.postedAt, w.postedAt)) return false;
  if (w.mediaType && !w.mediaType.in.includes(r.mediaType)) return false;
  const uv = w.unifiedVideoLink?.unifiedVideoId.in;
  if (uv && !(r.unifiedVideoLink && uv.includes(r.unifiedVideoLink.unifiedVideoId))) return false;
  for (const rel of ["scheduledPostTarget", "facebookCrosspostTarget"] as const) {
    const ids = w[rel]?.scheduledPostId.in;
    if (ids && !(r[rel] && ids.includes(r[rel]!.scheduledPostId))) return false;
  }
  return true;
}
function postMatches(p: FakePost, w: any = {}): boolean {
  if (w.OR && !w.OR.some((o: any) => postMatches(p, o))) return false;
  if (w.id?.in && !w.id.in.includes(p.id)) return false;
  if (w.scheduledAt && !inWin(p.scheduledAt, w.scheduledAt)) return false;
  const some = w.targets?.some;
  if (some && !p.targets.some((t) =>
    (!some.publishedAt || inWin(t.publishedAt, some.publishedAt)) &&
    (!some.connectedAccountId?.in || some.connectedAccountId.in.includes(t.connectedAccountId)) &&
    (!some.platformPostId?.in || (t.platformPostId !== null && some.platformPostId.in.includes(t.platformPostId))))) return false;
  return true;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
/** One PUBLISHED Ripple post per `scheduledPostTarget` id, published at each row's postedAt. */
function postsFrom(rows: FakeRow[]): FakePost[] {
  const by = new Map<string, FakeRow[]>();
  for (const r of rows) if (r.scheduledPostTarget) {
    const id = r.scheduledPostTarget.scheduledPostId;
    by.set(id, [...(by.get(id) ?? []), r]);
  }
  return [...by].map(([id, rs]) => ({
    id, campaignId: null, status: "PUBLISHED", scheduledAt: rs[0].postedAt!,
    targets: rs.map((r) => ({
      connectedAccountId: r.connectedAccountId, platformPostId: r.platformPostId, publishedAt: r.postedAt,
      platformPost: { id: r.id }, facebookCrosspostPlatformPost: null,
    })),
  }));
}
/** findMany fakes that honour every filter the reads send. */
function serve(rows: FakeRow[], posts: FakePost[] = postsFrom(rows)) {
  db.platformPost.findMany.mockImplementation(async ({ where }: { where?: unknown }) =>
    rows.filter((r) => rowMatches(r, where)));
  db.scheduledPost.findMany.mockImplementation(async ({ where }: { where?: unknown }) =>
    posts.filter((p) => postMatches(p, where)));
  // The (platform, account) pairs that hold rows: the rail holders read.
  db.platformPost.groupBy.mockImplementation(async () => [
    ...new Map(rows.map((r) => [`${r.platform}|${r.connectedAccountId}`, { platform: r.platform, connectedAccountId: r.connectedAccountId }])).values(),
  ]);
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

// Round 3 (verify wf_5be826e7-820): the same dating drift through the OTHER
// edges listDoneVideos joins on. Each case failed on a85ba1b9b.
const card7 = async (at: Date) => (await aggregate({ range: "week", perCreator: true, now: at, timeZone })).total;
function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) (m = 1), y++;
  }
  return out;
}
const localDay = (at: Date) => zonedClock(at, timeZone).day;

describe("UnifiedVideo groups: one date whatever the window", () => {
  it("2 and 3 copies 0..40 days apart across month, year and DST edges: once in total, 7d == cells == card", async () => {
    const bad: string[] = [];
    for (const anchor of ["2026-10-28T16:00:00Z", "2026-12-29T04:30:00Z", "2026-03-06T16:00:00Z", "2026-10-31T03:30:00Z", "2026-02-27T12:00:00Z"]) {
      for (let gap = 0; gap <= 40; gap++) {
        for (const three of [false, true]) {
          const a = new Date(anchor);
          const b = new Date(a.getTime() + gap * 86_400_000);
          const c = new Date(a.getTime() + Math.ceil(gap / 2) * 86_400_000 + 3_600_000);
          const rows = [edgeRow("a", a.toISOString(), 100, { uv: "u" }), edgeRow("b", b.toISOString(), 10, { uv: "u" })];
          if (three) rows.push(edgeRow("c", c.toISOString(), 50, { uv: "u" }));
          serve(rows);
          let total = 0;
          for (const m of monthsBetween(localDay(a).slice(0, 7), localDay(b).slice(0, 7))) total += await monthPosted(m, b);
          if (total !== 1) bad.push(`total ${total} anchor=${anchor} gap=${gap} three=${three}`);
          for (const off of [0, 2, 6]) {
            const at = new Date(b.getTime() + off * 86_400_000);
            const d7 = await loadPostedInLastDays(gate, "creator", at);
            const c7 = await cells(lastLocalDays(localDay(at), 7), at);
            const w = await card7(at);
            if (d7 !== c7 || d7 !== w) bad.push(`7d ${d7} cells ${c7} card ${w} anchor=${anchor} gap=${gap} three=${three} off=${off}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  }, 120_000);

  it("the closure is one query per edge type, not one per video", async () => {
    serve(Array.from({ length: 20 }, (_, i) => edgeRow(`r${i}`, "2026-11-03T16:00:00Z", i, { uv: `u${i}` })));
    await loadPostedInLastDays(gate, "creator", new Date("2026-11-05T17:00:00Z"));
    expect(db.platformPost.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("copies joined by a Ripple post, not a UnifiedVideo", () => {
  const at = new Date("2026-11-05T17:00:00Z");

  it("Oct 28 (100) + Nov 1 (10) on one Ripple post: once across the months", async () => {
    serve([edgeRow("s", "2026-10-28T16:00:00Z", 100, { sp: "p" }), edgeRow("r", "2026-11-01T16:00:00Z", 10, { sp: "p" })]);
    expect((await monthPosted("2026-10", at)) + (await monthPosted("2026-11", at))).toBe(1);
  });

  it("Oct 25 (100) + Oct 30 (10) on one Ripple post, now Nov 5: 7d == cells == card", async () => {
    serve([edgeRow("s", "2026-10-25T16:00:00Z", 100, { sp: "p" }), edgeRow("r", "2026-10-30T16:00:00Z", 10, { sp: "p" })]);
    const d7 = await loadPostedInLastDays(gate, "creator", at);
    const c7 = await cells(lastLocalDays("2026-11-05", 7), at);
    expect({ d7, card: await card7(at) }).toEqual({ d7: c7, card: c7 });
    expect(c7).toBe(0);
  });

  it("a UnifiedVideo (best Oct 28) joined by a Ripple post to a no-UV Nov 1 row: once across the months", async () => {
    serve([
      edgeRow("s", "2026-10-28T16:00:00Z", 100, { uv: "u" }),
      edgeRow("t", "2026-10-28T17:00:00Z", 5, { uv: "u", sp: "p" }),
      edgeRow("r", "2026-11-01T16:00:00Z", 10, { sp: "p" }),
    ]);
    expect((await monthPosted("2026-10", at)) + (await monthPosted("2026-11", at))).toBe(1);
  });

  it("one Ripple post joining two unlinked copies 10 days apart, by row relation only: once", async () => {
    const a = edgeRow("a", "2026-10-25T16:00:00Z", 100, { platform: "INSTAGRAM" });
    const b = edgeRow("b", "2026-11-04T16:00:00Z", 10);
    serve([a, b], [{
      id: "p", campaignId: null, status: "PUBLISHED", scheduledAt: a.postedAt!, targets: [
        { connectedAccountId: a.connectedAccountId, platformPostId: null, publishedAt: a.postedAt, platformPost: { id: "a" }, facebookCrosspostPlatformPost: null },
        { connectedAccountId: b.connectedAccountId, platformPostId: null, publishedAt: b.postedAt, platformPost: { id: "b" }, facebookCrosspostPlatformPost: null },
      ],
    }]);
    const later = new Date("2026-11-20T17:00:00Z");
    expect((await monthPosted("2026-10", later)) + (await monthPosted("2026-11", later))).toBe(1);
  });
});

describe("a clip on two rails, joined only by its permalink", () => {
  const P = "https://www.instagram.com/reel/ABC/";
  const rails = (decision: Pick<EdgeOpt, "excluded" | "irrelevant">) => [
    edgeRow("tt", "2026-11-04T16:00:00Z", 500, { uv: "g" }),
    edgeRow("pfm", "2026-10-28T16:00:00Z", 450, { platform: "INSTAGRAM", permalink: P, acct: "pfm", uv: "g" }),
    edgeRow("partner", "2026-10-28T16:00:00Z", 520, { platform: "INSTAGRAM", permalink: "https://instagram.com/p/ABC", acct: "partner", ...decision }),
  ];

  it("a decided partner copy that outranks the grouped one: once across the months", async () => {
    serve(rails({ excluded: true }));
    const at = new Date("2026-11-20T17:00:00Z");
    expect((await monthPosted("2026-10", at)) + (await monthPosted("2026-11", at))).toBe(1);
  });

  it("the same, marked irrelevant: 7d == cells", async () => {
    serve(rails({ irrelevant: true }));
    const at = new Date("2026-11-05T17:00:00Z");
    expect(await loadPostedInLastDays(gate, "creator", at)).toBe(await cells(lastLocalDays("2026-11-05", 7), at));
  });

  it("pins the fifth parity gap: the card's representative is the most-viewed rail copy, the calendar's is not", async () => {
    const link = "https://www.tiktok.com/@c/video/123";
    serve([
      edgeRow("p", "2026-10-28T16:00:00Z", 1000, { acct: "rail-1", permalink: link, ppid: "123" }),
      edgeRow("a", "2026-10-28T16:00:00Z", 5, { acct: "rail-2", permalink: link, ppid: "123", uv: "u" }),
      edgeRow("b", "2026-11-02T16:00:00Z", 100, { uv: "u", permalink: "https://www.tiktok.com/@c/video/999", ppid: "999" }),
    ]);
    const at = new Date("2026-11-05T17:00:00Z");
    const d7 = await loadPostedInLastDays(gate, "creator", at);
    expect(d7).toBe(await cells(lastLocalDays("2026-11-05", 7), at));
    // Calendar: the grouped rail copy is kept, so the best is b (Nov 2), inside the week.
    expect(d7).toBe(1);
    expect((await aggregate({ range: "all", perCreator: true, now: at, timeZone })).total).toBe(1);
    // Card: the 1000-view rail copy represents the video (Oct 28), outside the week.
    expect(await card7(at)).toBe(0);
  });
});

describe("the closure is bounded", () => {
  it("stops after six rounds and warns when a chain of Ripple posts keeps growing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // r0 is the only row in the window; post p{i} joins r{i} and r{i+1}, ten days apart each.
    const rows = Array.from({ length: 16 }, (_, i) =>
      edgeRow(`r${i}`, new Date(Date.parse("2026-11-03T16:00:00Z") - i * 10 * 86_400_000).toISOString(), 10 + i));
    const posts: FakePost[] = rows.slice(0, -1).map((r, i) => ({
      id: `p${i}`, campaignId: null, status: "PUBLISHED", scheduledAt: rows[i + 1].postedAt!,
      targets: [r, rows[i + 1]].map((x) => ({
        connectedAccountId: x.connectedAccountId, platformPostId: null, publishedAt: x.postedAt,
        platformPost: { id: x.id }, facebookCrosspostPlatformPost: null,
      })),
    }));
    for (const [i, r] of rows.entries()) if (i < posts.length) r.scheduledPostTarget = { scheduledPostId: `p${i}` };
    serve(rows, posts);
    await readDaysDone({ lens: {}, timeZone, deals: [] }, ["2026-11-03"], now);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("after 6 rounds"));
    // Window read + 6 rounds of the Ripple-edge row read; never one query per video.
    expect(db.platformPost.findMany.mock.calls.length).toBeLessThanOrEqual(1 + 6 * 3);
    warn.mockRestore();
  });
});

// Round 4 (verify wf_e576f769-2ae). Each case failed on eafe2d32e.
const tgt = (r: FakeRow, pub: Date | null, rel: boolean) => ({
  connectedAccountId: r.connectedAccountId, platformPostId: r.platformPostId, publishedAt: pub,
  platformPost: rel ? { id: r.id } : null, facebookCrosspostPlatformPost: null,
});

describe("a legacy Ripple post joined to its rows only by (account, platform id)", () => {
  it("counts once across months and keeps 7d == cells for 0..40 day spacing", async () => {
    const bad: string[] = [];
    for (const anchor of ["2026-10-25T16:00:00Z", "2026-12-28T16:00:00Z"]) {
      for (let gap = 0; gap <= 40; gap++) {
        const a = edgeRow("a", anchor, 100);
        const b = edgeRow("b", new Date(Date.parse(anchor) + gap * 86_400_000).toISOString(), 10);
        serve([a, b], [{
          id: "p", campaignId: null, status: "PUBLISHED", scheduledAt: a.postedAt!,
          targets: [tgt(a, a.postedAt, false), tgt(b, a.postedAt, false)],
        }]);
        const at = new Date(b.postedAt!.getTime() + 86_400_000);
        let total = 0;
        for (const m of monthsBetween(localDay(a.postedAt!).slice(0, 7), localDay(b.postedAt!).slice(0, 7))) total += await monthPosted(m, at);
        if (total !== 1) bad.push(`anchor=${anchor} gap=${gap} total=${total}`);
        const d7 = await loadPostedInLastDays(gate, "creator", at);
        const c7 = await cells(lastLocalDays(localDay(at), 7), at);
        if (d7 !== c7) bad.push(`anchor=${anchor} gap=${gap} d7=${d7} c7=${c7}`);
      }
    }
    expect(bad).toEqual([]);
  }, 120_000);
});

describe("the rail search is bounded", () => {
  it("a creator with one account per platform sends no clip query", async () => {
    serve([
      edgeRow("t", "2026-11-03T16:00:00Z", 10, { permalink: "https://www.tiktok.com/@c/video/1", ppid: "1" }),
      edgeRow("i", "2026-11-03T17:00:00Z", 10, { platform: "INSTAGRAM", permalink: "https://www.instagram.com/reel/ABC/" }),
    ]);
    await loadPostedInLastDays(gate, "creator", now);
    expect(db.platformPost.findMany.mock.calls.some((c) => c[0].where.platform)).toBe(false);
    expect(db.platformPost.findMany).toHaveBeenCalledTimes(1);
  });

  it("scans the platform's holding accounts over merged +-2 day spans, with no text match", async () => {
    serve([
      edgeRow("pfm", "2026-11-03T16:00:00Z", 450, { platform: "INSTAGRAM", permalink: "https://www.instagram.com/reel/ABC/", acct: "pfm" }),
      edgeRow("partner", "2026-11-03T16:00:00Z", 520, { platform: "INSTAGRAM", permalink: "https://instagram.com/p/ABC", acct: "partner" }),
      edgeRow("tt", "2026-11-03T16:00:00Z", 10),
    ]);
    expect(await loadPostedInLastDays(gate, "creator", now)).toBe(2);
    const scans = db.platformPost.findMany.mock.calls.filter((c) => c[0].where.platform);
    expect(scans).toHaveLength(1);
    expect(scans[0][0].where).toMatchObject({
      platform: "INSTAGRAM",
      connectedAccountId: { in: ["pfm", "partner"] },
      OR: [{ postedAt: { gte: new Date("2026-11-01T16:00:00Z"), lte: new Date("2026-11-05T16:00:00Z") } }],
    });
    expect(scans[0][0].select).toEqual({ id: true, platform: true, permalinkUrl: true });
    expect(JSON.stringify(scans[0][0].where)).not.toContain("permalinkUrl");
  });

  it("still finds the rail copy of a closure row far outside the window (bounded by the row, not the window)", async () => {
    serve([
      edgeRow("tt", "2026-11-20T16:00:00Z", 500, { uv: "g" }),
      edgeRow("pfm", "2026-10-10T16:00:00Z", 450, { platform: "INSTAGRAM", permalink: "https://www.instagram.com/reel/ABC/", acct: "pfm", uv: "g" }),
      edgeRow("partner", "2026-10-10T16:00:00Z", 520, { platform: "INSTAGRAM", permalink: "https://instagram.com/p/ABC", acct: "partner", excluded: true }),
    ]);
    const at = new Date("2026-11-25T17:00:00Z");
    expect((await monthPosted("2026-10", at)) + (await monthPosted("2026-11", at))).toBe(1);
  });
});
