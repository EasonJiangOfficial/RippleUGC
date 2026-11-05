/**
 * The coach's daily video target calendar (lib/org/daily-target-calendar.ts,
 * contract C): day math in the creator's zone across DST and month
 * boundaries, deal start/end/pause, one count per video, pooled hits over
 * every deal and every lens account (owner 2026-11-04), future and
 * zero-target days, the summary, and the loader's reads (the published-only
 * Ripple read, the org lens, community-owned program deals excluded, no
 * bound account required).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn(), groupBy: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  buildDailyTargetCalendar,
  dealActiveOn,
  lastLocalDays,
  loadDailyTargetCalendar,
  loadPostedInLastDays,
  monthDays,
  MONTH_PATTERN,
  orgDealSetWhere,
  postedByDay,
  postedInLastDays,
  resolveCreatorTimeZone,
  type CalendarDeal,
  type TargetDay,
} from "@/lib/org/daily-target-calendar";
import { listDoneVideos, zonedDayWindow, type RipplePostRow, type SyncedVideoRow } from "@/lib/targets/daily-target";

const NY = "America/New_York";
/** 14:00 in New York on Thu 2026-10-22. */
const NOW = new Date("2026-10-22T18:00:00Z");

let n = 0;
type Row = SyncedVideoRow & { mediaUrl: string | null };
function row(over: Partial<Row> & { deal?: string } = {}): Row {
  n++;
  const { deal = "deal-a", ...rest } = over;
  return {
    id: `pp-${n}`,
    platform: "TIKTOK",
    platformPostId: `tt-${n}`,
    permalinkUrl: null,
    connectedAccountId: `acc-${deal}`,
    viewCount: 10,
    postedAt: new Date("2026-10-20T15:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    manualEarningsOverride: null,
    paymentPerVideoSnapshot: null,
    unifiedVideoLink: null,
    connectedAccount: { campaignId: deal },
    mediaUrl: "https://p16-sign.tiktokcdn-us.com/x.jpeg",
    ...rest,
  };
}
type RowWhere = {
  OR?: RowWhere[];
  postedAt?: { gte: Date; lt?: Date; lte?: Date };
  platform?: string;
  connectedAccountId?: { in: string[] };
  unifiedVideoLink?: { unifiedVideoId: { in: string[] } };
  permalinkUrl?: { contains: string };
  id?: { in: string[] };
};
function rowMatches(r: Row, w: RowWhere): boolean {
  if (w.OR && !w.OR.some((o) => rowMatches(r, o))) return false;
  if (w.postedAt && !(r.postedAt >= w.postedAt.gte && (!w.postedAt.lt || r.postedAt < w.postedAt.lt) && (!w.postedAt.lte || r.postedAt <= w.postedAt.lte))) return false;
  if (w.platform && r.platform !== w.platform) return false;
  if (w.connectedAccountId && !w.connectedAccountId.in.includes(r.connectedAccountId)) return false;
  const uv = w.unifiedVideoLink?.unifiedVideoId.in;
  if (uv && !(r.unifiedVideoLink && uv.includes(r.unifiedVideoLink.unifiedVideoId))) return false;
  if (w.permalinkUrl && !(r.permalinkUrl ?? "").includes(w.permalinkUrl.contains)) return false;
  if (w.id && !w.id.in.includes(r.id)) return false;
  return true;
}
/**
 * The DB's filters, applied for real: the padded date window, then the
 * closure's reads (by UnifiedVideo id, by rail permalink token, by row id).
 */
function serveRows(get: () => Row[]) {
  // The (platform, account) pairs that hold rows: the rail holders read.
  mockPrisma.platformPost.groupBy.mockImplementation(async () => [
    ...new Map(get().map((r) => [`${r.platform}|${r.connectedAccountId}`, { platform: r.platform, connectedAccountId: r.connectedAccountId }])).values(),
  ]);
  return async ({ where }: { where: RowWhere }) => get().filter((r) => rowMatches(r, where));
}
function ripple(over: Partial<RipplePostRow> = {}): RipplePostRow {
  return {
    campaignId: "deal-a",
    status: "PUBLISHED",
    scheduledAt: new Date("2026-10-20T15:00:00Z"),
    targets: [{ connectedAccountId: "acc-deal-a", platformPostId: null, publishedAt: new Date("2026-10-20T15:00:00Z"), platformPost: null, facebookCrosspostPlatformPost: null }],
    ...over,
  };
}
const JOINED = new Date("2026-09-01T12:00:00Z");
function deal(over: Partial<CalendarDeal> = {}): CalendarDeal {
  return { id: "deal-a", dailyVideos: 1, createdAt: JOINED, archivedAt: null, ...over };
}

function build(args: {
  month?: string;
  deals?: CalendarDeal[];
  synced?: Row[];
  ripple?: RipplePostRow[];
  now?: Date;
  tz?: string;
}) {
  const now = args.now ?? NOW;
  return buildDailyTargetCalendar({
    month: args.month ?? "2026-10",
    timeZone: args.tz ?? NY,
    now,
    deals: args.deals ?? [deal()],
    videos: listDoneVideos(args.synced ?? [], args.ripple ?? [], now),
  });
}
const on = (days: TargetDay[], date: string) => days.find((d) => d.date === date)!;

describe("monthDays and the month param", () => {
  it("lists every calendar day, leap February included", () => {
    expect(monthDays("2026-10")).toHaveLength(31);
    expect(monthDays("2026-11")).toHaveLength(30);
    expect(monthDays("2028-02")).toHaveLength(29);
    expect(monthDays("2026-10")[0]).toBe("2026-10-01");
    expect(monthDays("2026-10")[30]).toBe("2026-10-31");
  });

  it("accepts only YYYY-MM in 2000-2099", () => {
    for (const ok of ["2026-10", "2000-01", "2099-12"]) expect(MONTH_PATTERN.test(ok)).toBe(true);
    for (const bad of ["2026-13", "2026-00", "2026-1", "1999-12", "26-10", "2026-10-01", ""]) {
      expect(MONTH_PATTERN.test(bad)).toBe(false);
    }
  });
});

describe("day math in the creator's zone", () => {
  it("buckets by the creator's local day, not UTC (month boundary)", () => {
    // 2026-11-01 03:30Z is Oct 31, 23:30 in New York (EDT, UTC-4).
    const late = row({ postedAt: new Date("2026-11-01T03:30:00Z") });
    const oct = build({ synced: [late], now: new Date("2026-11-05T18:00:00Z") });
    expect(on(oct.days, "2026-10-31").posted).toBe(1);
    const nov = build({ month: "2026-11", synced: [late], now: new Date("2026-11-05T18:00:00Z") });
    expect(on(nov.days, "2026-11-01").posted).toBe(0);
  });

  it("keeps a 25-hour DST day whole (New York falls back on 2026-11-01)", () => {
    const w = zonedDayWindow("2026-11-01", NY);
    expect(w.end.getTime() - w.start.getTime()).toBe(25 * 3_600_000);
    const now = new Date("2026-11-05T18:00:00Z");
    const early = row({ postedAt: new Date("2026-11-01T04:30:00Z") }); // 00:30 EDT
    const late = row({ postedAt: new Date("2026-11-02T04:30:00Z") }); // 23:30 EST, still Nov 1
    const next = row({ postedAt: new Date("2026-11-02T05:30:00Z") }); // 00:30 EST Nov 2
    const cal = build({ month: "2026-11", synced: [early, late, next], now });
    expect(on(cal.days, "2026-11-01")).toMatchObject({ posted: 2, target: 1, status: "hit" });
    expect(on(cal.days, "2026-11-02")).toMatchObject({ posted: 1, status: "hit" });
  });

  it("keeps a 23-hour DST day whole (New York springs forward on 2026-03-08)", () => {
    const w = zonedDayWindow("2026-03-08", NY);
    expect(w.end.getTime() - w.start.getTime()).toBe(23 * 3_600_000);
    const now = new Date("2026-03-20T18:00:00Z");
    const lastMinute = row({ postedAt: new Date("2026-03-09T03:59:00Z") }); // 23:59 EDT Mar 8
    const cal = build({ month: "2026-03", synced: [lastMinute], deals: [deal({ createdAt: new Date("2026-01-01T00:00:00Z") })], now });
    expect(on(cal.days, "2026-03-08").posted).toBe(1);
    expect(on(cal.days, "2026-03-09").posted).toBe(0);
  });

  it("reports the zone and today in that zone", () => {
    // 2026-10-23 02:00Z is still Oct 22 in New York but Oct 23 in Tokyo.
    const now = new Date("2026-10-23T02:00:00Z");
    expect(build({ now }).today).toBe("2026-10-22");
    expect(build({ now, tz: "Asia/Tokyo" })).toMatchObject({ today: "2026-10-23", timeZone: "Asia/Tokyo" });
  });
});

describe("deal start, end and pause (isDealActiveOnDay, zoned)", () => {
  const created = new Date("2026-10-10T15:00:00Z"); // Oct 10, 11:00 NY
  const archived = new Date("2026-10-20T15:00:00Z"); // Oct 20, 11:00 NY

  it("a deal counts from the day after its row was created, until the day it is archived", () => {
    const d = deal({ createdAt: created, archivedAt: archived });
    expect(dealActiveOn(d, zonedDayWindow("2026-10-10", NY))).toBe(false);
    expect(dealActiveOn(d, zonedDayWindow("2026-10-11", NY))).toBe(true);
    expect(dealActiveOn(d, zonedDayWindow("2026-10-19", NY))).toBe(true);
    expect(dealActiveOn(d, zonedDayWindow("2026-10-20", NY))).toBe(false);
    const cal = build({ deals: [d] });
    expect(on(cal.days, "2026-10-10")).toMatchObject({ target: 0, status: "none" });
    expect(on(cal.days, "2026-10-11")).toMatchObject({ target: 1, status: "missed" });
    expect(on(cal.days, "2026-10-19").target).toBe(1);
    expect(on(cal.days, "2026-10-20")).toMatchObject({ target: 0, status: "none" });
  });

  it("dailyVideos 0 (paused) is a zero-target day, and a video that day still shows", () => {
    const cal = build({ deals: [deal({ dailyVideos: 0 })], synced: [row({})] });
    expect(on(cal.days, "2026-10-20")).toMatchObject({ target: 0, posted: 1, status: "none" });
    expect(on(cal.days, "2026-10-20").videos).toHaveLength(1);
  });

  it("targets add across the deals active that day", () => {
    const cal = build({ deals: [deal({ dailyVideos: 2 }), deal({ id: "deal-b", dailyVideos: 1 })] });
    expect(on(cal.days, "2026-10-05").target).toBe(3);
  });
});

describe("what counts as posted", () => {
  it("a video cross-posted to several platforms counts once, with every platform", () => {
    const g = { unifiedVideoLink: { unifiedVideoId: "uv-1" } };
    const tt = row({ ...g, viewCount: 50 });
    const ig = row({ ...g, platform: "INSTAGRAM", viewCount: 900, connectedAccountId: "acc-ig" });
    const day = on(build({ synced: [tt, ig] }).days, "2026-10-20");
    expect(day).toMatchObject({ posted: 1, target: 1, status: "hit", platforms: ["INSTAGRAM", "TIKTOK"] });
    // The representative row is the most-viewed one, the row the slideout opens.
    expect(day.videos).toEqual([
      { postId: ig.id, thumbnailUrl: expect.any(String), platforms: ["INSTAGRAM", "TIKTOK"] },
    ]);
  });

  it("is pooled: two videos on deal A meet a 1 + 1 target (owner 2026-11-04, supposed vs did)", () => {
    const deals = [deal(), deal({ id: "deal-b" })];
    const day = on(build({ deals, synced: [row({}), row({})] }).days, "2026-10-20");
    expect(day).toMatchObject({ posted: 2, target: 2, status: "hit" });
    const both = on(build({ deals, synced: [row({}), row({ deal: "deal-b" })] }).days, "2026-10-20");
    expect(both).toMatchObject({ posted: 2, target: 2, status: "hit" });
  });

  it("a published Ripple post not synced yet counts, with no row to show", () => {
    const day = on(build({ ripple: [ripple()] }).days, "2026-10-20");
    expect(day).toMatchObject({ posted: 1, status: "hit", videos: [] });
  });

  it("a video on an unbound account counts (Meer: every account has campaignId NULL)", () => {
    const unbound = row({ connectedAccount: { campaignId: null } });
    const day = on(build({ synced: [unbound] }).days, "2026-10-20");
    expect(day).toMatchObject({ posted: 1, target: 1, status: "hit" });
    expect(day.videos.map((v) => v.postId)).toEqual([unbound.id]);
  });

  it("a video on an account bound to a deal outside the set still counts (the lens read decides)", () => {
    const day = on(build({ synced: [row({ deal: "a-community-program" })] }).days, "2026-10-20");
    expect(day).toMatchObject({ posted: 1, status: "hit" });
  });

  it("orders a day's videos by when they went live", () => {
    const later = row({ postedAt: new Date("2026-10-20T20:00:00Z") });
    const earlier = row({ postedAt: new Date("2026-10-20T13:00:00Z") });
    const day = on(build({ synced: [later, earlier] }).days, "2026-10-20");
    expect(day.videos.map((v) => v.postId)).toEqual([earlier.id, later.id]);
  });
});

describe("statuses and the summary", () => {
  it("future days are 'future' and carry no videos", () => {
    const cal = build({});
    expect(on(cal.days, "2026-10-23")).toMatchObject({ status: "future", posted: 0, videos: [] });
    expect(on(cal.days, "2026-10-31").status).toBe("future");
  });

  it("hit / partial / missed on completed days", () => {
    const deals = [deal({ dailyVideos: 2 })];
    const cal = build({
      deals,
      synced: [
        row({ postedAt: new Date("2026-10-05T15:00:00Z") }),
        row({ postedAt: new Date("2026-10-05T16:00:00Z") }),
        row({ postedAt: new Date("2026-10-06T15:00:00Z") }),
      ],
    });
    expect(on(cal.days, "2026-10-05").status).toBe("hit");
    expect(on(cal.days, "2026-10-06").status).toBe("partial");
    expect(on(cal.days, "2026-10-07").status).toBe("missed");
  });

  it("the summary counts finished days with a target, and today only once it is hit", () => {
    // Joined Oct 15 (NY): Oct 16-21 are six finished target days; today is Oct 22.
    const deals = [deal({ createdAt: new Date("2026-10-15T15:00:00Z") })];
    const hits = ["2026-10-16", "2026-10-18", "2026-10-21"].map((d) => row({ postedAt: new Date(`${d}T15:00:00Z`) }));
    const open = build({ deals, synced: hits });
    expect(on(open.days, "2026-10-22").status).toBe("missed");
    expect(open.summary).toEqual({ hitDays: 3, targetDays: 6 });
    const doneToday = build({ deals, synced: [...hits, row({ postedAt: new Date("2026-10-22T14:00:00Z") })] });
    expect(on(doneToday.days, "2026-10-22").status).toBe("hit");
    expect(doneToday.summary).toEqual({ hitDays: 4, targetDays: 7 });
  });

  it("a month with no deal reads 'none' everywhere and an empty summary, videos still shown", () => {
    const cal = build({ deals: [] , synced: [row({})] });
    expect(cal.days.filter((d) => d.date <= "2026-10-22").every((d) => d.status === "none")).toBe(true);
    expect(on(cal.days, "2026-10-20").posted).toBe(1);
    expect(cal.summary).toEqual({ hitDays: 0, targetDays: 0 });
  });

  it("pooled hit, partial and missed over two deals (target 4 + 5 = 9)", () => {
    const deals = [deal({ dailyVideos: 4 }), deal({ id: "deal-b", dailyVideos: 5 })];
    const at = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00Z`);
    const nine = Array.from({ length: 9 }, (_, i) => row({ postedAt: at("2026-10-05", 12 + i) }));
    const three = Array.from({ length: 3 }, (_, i) => row({ postedAt: at("2026-10-06", 12 + i) }));
    const cal = build({ deals, synced: [...nine, ...three] });
    expect(on(cal.days, "2026-10-05")).toMatchObject({ target: 9, posted: 9, status: "hit" });
    expect(on(cal.days, "2026-10-06")).toMatchObject({ target: 9, posted: 3, status: "partial" });
    expect(on(cal.days, "2026-10-07")).toMatchObject({ target: 9, posted: 0, status: "missed" });
  });
});

describe("every deal counts toward the target (owner 2026-11-04)", () => {
  const TOR = "America/Toronto";
  const NOV4 = new Date("2026-11-04T17:00:00Z");

  it("Nolan: OPEN ART 4 (bound) + Teamily 5 (no account) = 9 every day", () => {
    // The builder never sees accounts: a deal with no bound account adds the same.
    const deals = [deal({ id: "open-art", dailyVideos: 4 }), deal({ id: "teamily", dailyVideos: 5 })];
    const cal = build({ month: "2026-11", tz: TOR, now: NOV4, deals });
    expect(on(cal.days, "2026-11-02").target).toBe(9);
    expect(on(cal.days, "2026-11-03")).toMatchObject({ target: 9, status: "missed" });
  });

  it("keeps the 25-hour DST day whole in Toronto (falls back 2026-11-01), pooled", () => {
    const w = zonedDayWindow("2026-11-01", TOR);
    expect(w.end.getTime() - w.start.getTime()).toBe(25 * 3_600_000);
    const deals = [deal({ id: "open-art", dailyVideos: 1 }), deal({ id: "teamily", dailyVideos: 1 })];
    const early = row({ deal: "open-art", postedAt: new Date("2026-11-01T04:30:00Z") }); // 00:30 EDT
    const late = row({ connectedAccount: { campaignId: null }, postedAt: new Date("2026-11-02T04:30:00Z") }); // 23:30 EST
    const next = row({ postedAt: new Date("2026-11-02T05:30:00Z") }); // 00:30 EST Nov 2
    const cal = build({ month: "2026-11", tz: TOR, now: NOV4, deals, synced: [early, late, next] });
    expect(on(cal.days, "2026-11-01")).toMatchObject({ target: 2, posted: 2, status: "hit" });
    expect(on(cal.days, "2026-11-02")).toMatchObject({ target: 2, posted: 1, status: "partial" });
  });

  it("archived, created-after and paused deals drop out on the right days", () => {
    const deals = [
      deal({ id: "base", dailyVideos: 1 }),
      deal({ id: "archived", dailyVideos: 2, archivedAt: new Date("2026-10-10T15:00:00Z") }),
      deal({ id: "late", dailyVideos: 4, createdAt: new Date("2026-10-15T15:00:00Z") }),
      deal({ id: "paused", dailyVideos: 0 }),
    ];
    const cal = build({ deals });
    expect(on(cal.days, "2026-10-09").target).toBe(3); // base + archived
    expect(on(cal.days, "2026-10-10").target).toBe(1); // archived that day
    expect(on(cal.days, "2026-10-15").target).toBe(1); // late created that day
    expect(on(cal.days, "2026-10-16").target).toBe(5); // base + late
  });
});

describe("loadDailyTargetCalendar — the reads", () => {
  const COMMUNITY = { orgId: "org-c", orgKind: "COMMUNITY" as const };
  const BRAND = { orgId: "org-b", orgKind: "BRAND" as const };
  const STATUSES_WHERE = (args: { where: { status: { in: string[] } } }) => args.where.status.in;
  const scheduledRows: (RipplePostRow & { id: string })[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    scheduledRows.length = 0;
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: null, driveWatchFolders: [{ timezone: "America/Los_Angeles" }] });
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "deal-a", userId: "creator-1", brandId: null, dailyVideos: 1, createdAt: JOINED, archivedAt: null },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    // The DB's status filter, applied for real: only rows whose status the
    // query asks for come back.
    mockPrisma.scheduledPost.findMany.mockImplementation(async (args: { where: { status: { in: string[] } } }) =>
      scheduledRows.filter((r) => STATUSES_WHERE(args).includes(r.status)),
    );
  });

  it("never counts a scheduled-but-unpublished post on a past day, even inside the overdue grace", () => {
    // 00:30 in Los Angeles on Oct 21; a post scheduled for 23:45 on Oct 20 is
    // only 45 minutes past due, which the reminders would still count.
    const now = new Date("2026-10-21T07:30:00Z");
    scheduledRows.push(
      { id: "sp-1", ...ripple({ status: "SCHEDULED", scheduledAt: new Date("2026-10-21T06:45:00Z"), targets: [{ connectedAccountId: "acc-deal-a", platformPostId: null, publishedAt: null, platformPost: null, facebookCrosspostPlatformPost: null }] }) },
      { id: "sp-2", ...ripple({ status: "PUBLISHING", scheduledAt: new Date("2026-10-21T06:50:00Z"), targets: [{ connectedAccountId: "acc-deal-a", platformPostId: null, publishedAt: null, platformPost: null, facebookCrosspostPlatformPost: null }] }) },
    );
    return loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", now).then((cal) => {
      expect(STATUSES_WHERE(mockPrisma.scheduledPost.findMany.mock.calls[0][0])).toEqual(["PUBLISHED", "PARTIALLY_PUBLISHED"]);
      expect(on(cal.days, "2026-10-20")).toMatchObject({ posted: 0, status: "missed" });
    });
  });

  it("reads the creator's zone and pads the month by three local days", async () => {
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    expect(cal.timeZone).toBe("America/Los_Angeles");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({
      gte: new Date("2026-09-28T07:00:00Z"),
      lt: new Date("2026-11-04T08:00:00Z"),
    });
    expect(where.mediaType).toEqual({ in: ["VIDEO", "REELS", "REEL"] });
  });

  it("no month = the creator's current local month", async () => {
    // 2026-11-01 05:00Z is still Oct 31 in Los Angeles.
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", null, new Date("2026-11-01T05:00:00Z"));
    expect(cal.month).toBe("2026-10");
  });

  it("community: the deal read needs no bound account and drops community-owned program deals", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "open-art", userId: "creator-1", brandId: "brand-oa", dailyVideos: 4, createdAt: JOINED, archivedAt: null },
      { id: "teamily", userId: "creator-1", brandId: null, dailyVideos: 5, createdAt: JOINED, archivedAt: null },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([row({ deal: "open-art" })]);
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    const dealWhere = mockPrisma.campaign.findMany.mock.calls[0][0].where;
    expect(dealWhere).toEqual({
      userId: "creator-1",
      isMaster: false,
      // The community's own program row (brandId = the community) is not a deal.
      OR: [{ brandId: null }, { brand: { orgType: { not: "COMMUNITY" } } }],
    });
    expect(JSON.stringify(dealWhere)).not.toContain("connectedAccounts");
    expect(dealWhere).toEqual(orgDealSetWhere(COMMUNITY, "creator-1"));
    expect(on(cal.days, "2026-10-20")).toMatchObject({ target: 9, posted: 1, status: "partial" });
    // The post read is every lens account, never `campaignId in ids`.
    const accountWhere = mockPrisma.platformPost.findMany.mock.calls[0][0].where.connectedAccount;
    expect(accountWhere).toEqual({ userId: "creator-1", disconnectedAt: null });
    expect(JSON.stringify(accountWhere)).not.toContain("campaignId");
    // Ripple posts not synced yet: the same lens, never the deal set.
    const rippleArgs = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(rippleArgs.where.campaignId).toBeUndefined();
    expect(rippleArgs.where.targets).toEqual({ some: { connectedAccount: { userId: "creator-1", disconnectedAt: null } } });
    expect(rippleArgs.select.targets.where).toEqual({ connectedAccount: { userId: "creator-1", disconnectedAt: null } });
  });

  it("the brand lens pins deals to this brand's and the creator's personal deals, posts to the lens", async () => {
    await loadDailyTargetCalendar(BRAND, "creator-1", "2026-10", NOW);
    const lens = {
      userId: "creator-1",
      disconnectedAt: null,
      OR: [{ campaign: { brandId: "org-b" } }, { campaignId: null }, { campaign: { brandId: null } }],
    };
    const dealWhere = mockPrisma.campaign.findMany.mock.calls[0][0].where;
    expect(dealWhere).toEqual({ userId: "creator-1", isMaster: false, OR: [{ brandId: null }, { brandId: "org-b" }] });
    expect(JSON.stringify(dealWhere)).not.toContain("connectedAccounts");
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.connectedAccount).toEqual(lens);
  });

  it("Meer: no deal and every account unbound still reads and counts his posts", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockResolvedValue([row({ connectedAccount: { campaignId: null } })]);
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    expect(on(cal.days, "2026-10-20")).toMatchObject({ target: 0, posted: 1, status: "none" });
  });

  it("drops the org-root deal row; with no deal left both post reads still run", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "root", userId: "org-b", brandId: "org-b", dailyVideos: 3, createdAt: JOINED, archivedAt: null },
    ]);
    const cal = await loadDailyTargetCalendar(BRAND, "creator-1", "2026-10", NOW);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalledTimes(1);
    expect(cal.days.every((d) => d.target === 0)).toBe(true);
  });

  it("the payload is money-free and email-free", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      row({ paymentPerVideoSnapshot: 12.5, manualEarningsOverride: 40 }),
    ]);
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    const json = JSON.stringify(cal);
    expect(json).not.toMatch(/email|payment|earnings|override|snapshot|amount|\$/i);
    expect(Object.keys(cal).sort()).toEqual(["days", "month", "summary", "timeZone", "today"]);
    expect(Object.keys(cal.days[0]).sort()).toEqual(["date", "platforms", "posted", "status", "target", "videos"]);
  });
});

// 2026-11-04 (verification finding 1): the Ripple half reads through the SAME
// lens as the synced half, so a post counts the same before and after it syncs.
describe("loadDailyTargetCalendar — unsynced Ripple posts read through the lens", () => {
  const COMMUNITY = { orgId: "org-c", orgKind: "COMMUNITY" as const };
  const BRAND = { orgId: "org-b", orgKind: "BRAND" as const };
  /** The creator's accounts as the DB holds them. */
  const ACCOUNTS: Record<string, { userId: string; disconnectedAt: null; campaignId: string | null; brandId: string | null }> = {
    "acc-ugm": { userId: "creator-1", disconnectedAt: null, campaignId: "deal-ugm", brandId: "org-c" },
    "acc-free": { userId: "creator-1", disconnectedAt: null, campaignId: null, brandId: null },
    "acc-other-brand": { userId: "creator-1", disconnectedAt: null, campaignId: "deal-x", brandId: "org-x" },
    "acc-b": { userId: "creator-1", disconnectedAt: null, campaignId: "deal-b", brandId: "org-b" },
  };
  type Lens = { userId?: string; disconnectedAt?: null; OR?: Record<string, unknown>[] };
  /** The lens shapes orgVisibleAccountWhere emits, evaluated the DB's way. */
  function inLens(accId: string, lens: Lens | undefined): boolean {
    if (!lens) return true;
    const a = ACCOUNTS[accId];
    if (!a || (lens.userId && a.userId !== lens.userId)) return false;
    if (!lens.OR) return true;
    return lens.OR.some((c) =>
      "campaignId" in c
        ? a.campaignId === null
        : a.campaignId !== null && a.brandId === (c.campaign as { brandId: string | null }).brandId,
    );
  }
  let posts: RipplePostRow[] = [];
  let synced: Row[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: NY, driveWatchFolders: [] });
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "deal-a", userId: "creator-1", brandId: null, dailyVideos: 1, createdAt: JOINED, archivedAt: null },
    ]);
    posts = [];
    synced = [];
    mockPrisma.platformPost.findMany.mockImplementation(async () => synced);
    // The DB, for real: `targets.some.connectedAccount` filters the posts,
    // the select's `targets.where` filters the targets, the select projects.
    mockPrisma.scheduledPost.findMany.mockImplementation(
      async (args: {
        where: { campaignId?: { in: string[] }; targets?: { some?: { connectedAccount?: Lens } } };
        select: { targets: { where?: { connectedAccount?: Lens }; select: Record<string, unknown> } };
      }) =>
        posts
          .filter((p) => !args.where.campaignId || args.where.campaignId.in.includes(p.campaignId ?? ""))
          .filter((p) => p.targets.some((t) => inLens(t.connectedAccountId, args.where.targets?.some?.connectedAccount)))
          .map((p) => ({
            ...p,
            targets: p.targets
              .filter((t) => inLens(t.connectedAccountId, args.select.targets.where?.connectedAccount))
              .map((t) =>
                Object.fromEntries(
                  Object.entries(t).filter(([k]) => k in args.select.targets.select),
                ) as RipplePostRow["targets"][number],
              ),
          })),
    );
  });
  const target = (acc: string, over: Partial<RipplePostRow["targets"][number]> = {}) => ({
    connectedAccountId: acc,
    platformPostId: null,
    publishedAt: new Date("2026-10-20T15:00:00Z"),
    platformPost: null,
    facebookCrosspostPlatformPost: null,
    ...over,
  });

  it("counts an unsynced post on a community-program-deal account (deal outside the set)", async () => {
    posts = [ripple({ campaignId: "deal-ugm", targets: [target("acc-ugm")] })];
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    expect(on(cal.days, "2026-10-20")).toMatchObject({ posted: 1, status: "hit" });
  });

  it("counts an unsynced post with campaignId null", async () => {
    posts = [ripple({ campaignId: null, targets: [target("acc-free")] })];
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    expect(on(cal.days, "2026-10-20")).toMatchObject({ posted: 1, status: "hit" });
  });

  it("brand lens: a post on a personal deal whose only target is on another brand's account does NOT count", async () => {
    posts = [ripple({ campaignId: "deal-a", targets: [target("acc-other-brand")] })];
    const cal = await loadDailyTargetCalendar(BRAND, "creator-1", "2026-10", NOW);
    expect(on(cal.days, "2026-10-20")).toMatchObject({ posted: 0, status: "missed" });
    // Same post, a target on this brand's account: counted.
    posts = [ripple({ campaignId: "deal-a", targets: [target("acc-b")] })];
    const ok = await loadDailyTargetCalendar(BRAND, "creator-1", "2026-10", NOW);
    expect(on(ok.days, "2026-10-20").posted).toBe(1);
  });

  it("a synced plus unsynced pair counts once", async () => {
    const pp = row({ connectedAccountId: "acc-free", connectedAccount: { campaignId: null } });
    synced = [pp];
    posts = [ripple({ campaignId: null, targets: [target("acc-free", { platformPostId: pp.platformPostId, platformPost: { id: pp.id } })] })];
    const cal = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOW);
    expect(on(cal.days, "2026-10-20")).toMatchObject({ posted: 1, videos: [{ postId: pp.id }] });
  });

  it("a lens target not synced yet counts even when its other target synced outside the lens", async () => {
    // The outside target's PlatformPost is never in the synced read; read
    // unfiltered, it would mark the post "synced elsewhere" and drop it.
    posts = [
      ripple({
        campaignId: "deal-a",
        targets: [target("acc-b"), target("acc-other-brand", { platformPostId: "x-1", platformPost: { id: "pp-outside" } })],
      }),
    ];
    const cal = await loadDailyTargetCalendar(BRAND, "creator-1", "2026-10", NOW);
    expect(on(cal.days, "2026-10-20").posted).toBe(1);
  });
});

// 2026-10-25 (review leftover b): the identity block's "n videos in 7d" is
// THIS module's posted counter over the last 7 local days, from the same
// reads the cells are built from, so it always equals the sum of those cells.
describe("loadPostedInLastDays — the identity block's 7-day count is the cells' sum", () => {
  const COMMUNITY = { orgId: "org-c", orgKind: "COMMUNITY" as const };
  /** 11:00 in Los Angeles on Tue 2026-11-03 (after the Nov 1 DST change). */
  const NOV3 = new Date("2026-11-03T19:00:00Z");
  let rows: Row[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: "America/Los_Angeles", driveWatchFolders: [] });
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "deal-a", userId: "creator-1", brandId: null, dailyVideos: 1, createdAt: JOINED, archivedAt: null },
    ]);
    // The DB's window filter, applied for real. Every row is a lens account
    // (the fixture models one creator's live accounts), bound or not.
    mockPrisma.platformPost.findMany.mockImplementation(serveRows(() => rows));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    const link = "https://www.instagram.com/reel/RAIL1/";
    rows = [
      // Oct 27 local: one day outside the window.
      row({ postedAt: new Date("2026-10-28T05:00:00Z") }),
      // Oct 29: one video cross-posted to two platforms (one UnifiedVideo).
      row({ postedAt: new Date("2026-10-29T15:00:00Z"), unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      row({ platform: "INSTAGRAM", postedAt: new Date("2026-10-29T16:00:00Z"), unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      // Oct 31: one reel on two rails (two accounts, one permalink).
      row({ platform: "INSTAGRAM", permalinkUrl: link, connectedAccountId: "acc-partner", postedAt: new Date("2026-10-31T17:00:00Z") }),
      row({ platform: "INSTAGRAM", permalinkUrl: "https://instagram.com/p/RAIL1", connectedAccountId: "acc-pfm", postedAt: new Date("2026-10-31T17:00:00Z") }),
      // Nov 1, 00:30 local (still PDT).
      row({ postedAt: new Date("2026-11-01T07:30:00Z") }),
      // Nov 2.
      row({ postedAt: new Date("2026-11-02T20:00:00Z") }),
      // Nov 3, on an UNBOUND lens account: counted (owner 2026-11-04).
      row({ connectedAccount: { campaignId: null }, postedAt: new Date("2026-11-03T16:00:00Z") }),
      // A video whose most-viewed copy went up Oct 27: every read dates it
      // Oct 27, so it is outside the 7 days even though a copy is inside.
      row({ postedAt: new Date("2026-10-27T18:00:00Z"), viewCount: 1000, unifiedVideoLink: { unifiedVideoId: "uv-2" } }),
      row({ platform: "INSTAGRAM", postedAt: new Date("2026-10-29T18:00:00Z"), viewCount: 5, unifiedVideoLink: { unifiedVideoId: "uv-2" } }),
    ];
  });

  it("equals the posted figures of the last 7 calendar cells, across a month boundary", async () => {
    const n = await loadPostedInLastDays(COMMUNITY, "creator-1", NOV3);
    const oct = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-10", NOV3);
    const nov = await loadDailyTargetCalendar(COMMUNITY, "creator-1", "2026-11", NOV3);
    const week = lastLocalDays("2026-11-03", 7);
    expect(week).toEqual(["2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
    const cells = [...oct.days, ...nov.days].filter((d) => week.includes(d.date));
    expect(cells).toHaveLength(7);
    const sum = cells.reduce((s, d) => s + d.posted, 0);
    // Oct 29 (one cross-post), Oct 31 (one reel, two rails), Nov 1, Nov 2,
    // Nov 3 (the unbound account).
    expect(sum).toBe(5);
    expect(n).toBe(sum);
  });

  it("reads the requested days once, padded across the month and DST boundary", async () => {
    await loadPostedInLastDays(COMMUNITY, "creator-1", NOV3);
    const [dated, ...closure] = mockPrisma.platformPost.findMany.mock.calls.map((c) => c[0].where);
    expect(dated.postedAt).toEqual({ gte: new Date("2026-10-25T07:00:00Z"), lt: new Date("2026-11-07T08:00:00Z") });
    // Then one undated round of the closure: the rest of every UnifiedVideo
    // the window touched, and the other rail copies of each permalink. The
    // second round finds nothing new, so it sends nothing.
    expect(closure).toHaveLength(2);
    for (const w of closure) {
      expect(w.postedAt).toBeUndefined();
      expect(w.mediaType).toEqual(dated.mediaType);
      expect(w.connectedAccount).toEqual(dated.connectedAccount);
    }
    const group = closure.find((w) => w.unifiedVideoLink);
    expect(group.unifiedVideoLink.unifiedVideoId.in.sort()).toEqual(["uv-1", "uv-2"]);
    // The rail scan: every lens account holding Instagram rows (acc-deal-a,
    // acc-partner, acc-pfm), over the merged postedAt +- 2 day spans of the
    // Instagram rows with a clip key, with no text match. Both RAIL1 copies
    // are already held, so no follow-up read.
    const rail = closure.find((w) => w.platform);
    expect(rail.platform).toBe("INSTAGRAM");
    expect(rail.connectedAccountId.in.sort()).toEqual(["acc-deal-a", "acc-partner", "acc-pfm"]);
    expect(rail.OR).toEqual([{ postedAt: { gte: new Date("2026-10-29T17:00:00Z"), lte: new Date("2026-11-02T17:00:00Z") } }]);
    expect(JSON.stringify(rail)).not.toContain("permalinkUrl");
  });

  it("counts every lens account with no deal at all (Meer), the cells' way", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([]);
    expect(await loadPostedInLastDays(COMMUNITY, "creator-1", NOV3)).toBe(5);
    for (const c of mockPrisma.platformPost.findMany.mock.calls) {
      expect(c[0].where.connectedAccount).toEqual({ userId: "creator-1", disconnectedAt: null });
    }
  });

  it("postedInLastDays sums postedByDay over the given days only", () => {
    const videos = listDoneVideos(rows, [], NOV3);
    const byDay = postedByDay(videos, "America/Los_Angeles");
    // uv-1 only: uv-2 is dated by its most-viewed copy, on Oct 27.
    expect(byDay.get("2026-10-29")).toHaveLength(1);
    expect(byDay.get("2026-10-27")).toHaveLength(2); // uv-2 + the 22:00 local post
    expect(postedInLastDays([{ days: ["2026-10-31", "2026-11-02"], videos }], "America/Los_Angeles")).toBe(2);
    // The unbound account's video counts.
    expect(postedInLastDays([{ days: ["2026-11-03"], videos }], "America/Los_Angeles")).toBe(1);
  });
});


describe("padded calendar grouping across requested boundaries", () => {
  const gate = { orgId: "org", orgKind: "COMMUNITY" as const };
  const timeZone = "America/Toronto";
  const now = new Date("2026-11-05T07:00:00Z");
  let rows: Row[];
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: timeZone, driveWatchFolders: [] });
    mockPrisma.campaign.findMany.mockResolvedValue([]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    rows = [];
    mockPrisma.platformPost.findMany.mockImplementation(serveRows(() => rows));
  });

  it.each([true, false])("counts an Aug 30 / Sep 2 UnifiedVideo once over both months (IG wins: %s)", async (igWins) => {
    rows = [
      row({ platform: "INSTAGRAM", postedAt: new Date("2026-08-30T15:00:00Z"), viewCount: igWins ? 100 : 10, unifiedVideoLink: { unifiedVideoId: "boundary" } }),
      row({ platform: "TIKTOK", postedAt: new Date("2026-09-02T15:00:00Z"), viewCount: igWins ? 10 : 100, unifiedVideoLink: { unifiedVideoId: "boundary" } }),
    ];
    const aug = await loadDailyTargetCalendar(gate, "creator", "2026-08", now);
    const sep = await loadDailyTargetCalendar(gate, "creator", "2026-09", now);
    expect(on(aug.days, "2026-08-30").posted).toBe(igWins ? 1 : 0);
    expect(on(sep.days, "2026-09-02").posted).toBe(igWins ? 0 : 1);
    expect([...aug.days, ...sep.days].reduce((sum, day) => sum + day.posted, 0)).toBe(1);
    expect(await loadPostedInLastDays(gate, "creator", new Date("2026-09-03T15:00:00Z"))).toBe(1);
  });

  it("uses padding for grouping but never counts days outside the requested week or month", async () => {
    rows = [
      row({ postedAt: new Date("2026-10-29T15:00:00Z"), viewCount: 100, unifiedVideoLink: { unifiedVideoId: "outside" } }),
      row({ postedAt: new Date("2026-11-02T15:00:00Z"), viewCount: 10, unifiedVideoLink: { unifiedVideoId: "outside" } }),
      row({ postedAt: new Date("2026-11-06T15:00:00Z") }),
      row({ postedAt: new Date("2026-11-02T16:00:00Z") }),
    ];
    expect(await loadPostedInLastDays(gate, "creator", now)).toBe(1);
    const cal = await loadDailyTargetCalendar(gate, "creator", "2026-11", now);
    expect(on(cal.days, "2026-11-02").posted).toBe(1);
    const days = lastLocalDays("2026-11-05", 7);
    expect(cal.days.filter((day) => days.includes(day.date)).reduce((sum, day) => sum + day.posted, 0)).toBe(1);
    expect(cal.days.some((day) => day.date === "2026-10-29")).toBe(false);
  });

  it("resolves the creator zone from user, newest folder, then the default", async () => {
    expect(await resolveCreatorTimeZone("creator")).toBe(timeZone);
    expect(mockPrisma.user.findUnique.mock.calls[0][0].select.driveWatchFolders).toMatchObject({
      where: { timezone: { not: null } }, orderBy: { updatedAt: "desc" }, take: 1,
    });
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: "bad-zone", driveWatchFolders: [{ timezone: "Asia/Tokyo" }] });
    expect(await resolveCreatorTimeZone("creator")).toBe("Asia/Tokyo");
    mockPrisma.user.findUnique.mockResolvedValue(null);
    expect(await resolveCreatorTimeZone("creator")).toBe("America/New_York");
  });
});

// Round 5 (verify wf_3a26f81b-114): the closure's Ripple pair edge and rail
// scan against a fake that applies every filter, relation and lens the reads
// send, and throws on any key it does not know.
/* eslint-disable @typescript-eslint/no-explicit-any */
describe("closure edges with an honest fake", () => {
  const TZ = "America/New_York";
  const gate = { orgId: "org", orgKind: "COMMUNITY" as const };
  let LENS = new Set<string>();
  let hrows: any[] = [];
  let hposts: any[] = [];
  let k = 0;
  let warn: ReturnType<typeof vi.spyOn>;
  const hRow = (o: any) => {
    k++;
    return {
      id: `pp-${k}`, platform: "TIKTOK", platformPostId: `pid-${k}`, permalinkUrl: null,
      connectedAccountId: "A", viewCount: 10, postedAt: new Date(), excludeFromEarnings: false,
      markedIrrelevantAt: null, manualEarningsOverride: null, paymentPerVideoSnapshot: null,
      unifiedVideoLink: null, connectedAccount: { campaignId: null }, mediaUrl: null, mediaType: "VIDEO", ...o,
    };
  };
  const hPost = (o: any) => {
    k++;
    return { id: `sp-${k}`, campaignId: null, status: "PUBLISHED", videoId: "v", scheduledAt: new Date(), targets: [], ...o };
  };
  const pairTarget = (acct: string, pid: string, publishedAt: Date | null = null) =>
    ({ connectedAccountId: acct, platformPostId: pid, publishedAt, platformPost: null, facebookCrosspostPlatformPost: null });
  const inRange = (d: Date | null, r: any) => !!d && (!r.gte || d >= r.gte) && (!r.lt || d < r.lt) && (!r.lte || d <= r.lte);
  const rel = (r: any, kind: "scheduledPostTarget" | "facebookCrosspostTarget") => {
    for (const p of hposts) for (const t of p.targets) {
      const pp = kind === "scheduledPostTarget" ? t.platformPost : t.facebookCrosspostPlatformPost;
      if (pp?.id === r.id) return { scheduledPostId: p.id };
    }
    return null;
  };
  const rowOk = (r: any, w: any): boolean => {
    for (const [key, v] of Object.entries<any>(w)) {
      if (key === "OR") { if (!v.some((o: any) => rowOk(r, o))) return false; continue; }
      if (key === "mediaType") { if (!v.in.includes(r.mediaType)) return false; continue; }
      if (key === "connectedAccount") { if (!LENS.has(r.connectedAccountId)) return false; continue; }
      if (key === "postedAt") { if (!inRange(r.postedAt, v)) return false; continue; }
      if (key === "platform") { if (r.platform !== v) return false; continue; }
      if (key === "connectedAccountId") { if (typeof v === "string" ? r.connectedAccountId !== v : !v.in.includes(r.connectedAccountId)) return false; continue; }
      if (key === "platformPostId") { if (typeof v === "string" ? r.platformPostId !== v : !v.in.includes(r.platformPostId)) return false; continue; }
      if (key === "unifiedVideoLink") { if (!(r.unifiedVideoLink && v.unifiedVideoId.in.includes(r.unifiedVideoLink.unifiedVideoId))) return false; continue; }
      if (key === "id") { if (!v.in.includes(r.id)) return false; continue; }
      if (key === "scheduledPostTarget" || key === "facebookCrosspostTarget") {
        const x = rel(r, key); if (!(x && v.scheduledPostId.in.includes(x.scheduledPostId))) return false; continue;
      }
      throw new Error(`unknown row where key ${key}`);
    }
    return true;
  };
  const targetOk = (t: any, w: any): boolean => {
    for (const [key, v] of Object.entries<any>(w)) {
      if (key === "connectedAccount") { if (!LENS.has(t.connectedAccountId)) return false; continue; }
      if (key === "publishedAt") { if (!inRange(t.publishedAt, v)) return false; continue; }
      if (key === "connectedAccountId") { if (!v.in.includes(t.connectedAccountId)) return false; continue; }
      if (key === "platformPostId") { if (!(t.platformPostId && v.in.includes(t.platformPostId))) return false; continue; }
      throw new Error(`unknown target key ${key}`);
    }
    return true;
  };
  const postOk = (p: any, w: any): boolean => {
    for (const [key, v] of Object.entries<any>(w)) {
      if (key === "OR") { if (!v.some((o: any) => postOk(p, o))) return false; continue; }
      if (key === "videoId") { if (p.videoId == null) return false; continue; }
      if (key === "status") { if (!v.in.includes(p.status)) return false; continue; }
      if (key === "scheduledAt") { if (!inRange(p.scheduledAt, v)) return false; continue; }
      if (key === "id") { if (!v.in.includes(p.id)) return false; continue; }
      if (key === "targets") { if (!p.targets.some((t: any) => targetOk(t, v.some))) return false; continue; }
      throw new Error(`unknown post key ${key}`);
    }
    return true;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    k = 0; hrows = []; hposts = [];
    LENS = new Set(["A", "B", "C"]);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockPrisma.user.findUnique.mockResolvedValue({ timezone: TZ, driveWatchFolders: [] });
    mockPrisma.campaign.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockImplementation(async ({ where }: any) =>
      hrows.filter((r) => rowOk(r, where)).map((r) => ({
        ...r, scheduledPostTarget: rel(r, "scheduledPostTarget"), facebookCrosspostTarget: rel(r, "facebookCrosspostTarget"),
      })));
    mockPrisma.platformPost.groupBy.mockImplementation(async ({ where }: any) => [
      ...new Map(hrows.filter((r) => rowOk(r, where)).map((r) => [`${r.platform}|${r.connectedAccountId}`, { platform: r.platform, connectedAccountId: r.connectedAccountId }])).values(),
    ]);
    mockPrisma.scheduledPost.findMany.mockImplementation(async ({ where }: any) =>
      hposts.filter((p) => postOk(p, where)).map((p) => ({ ...p, targets: p.targets.filter((t: any) => LENS.has(t.connectedAccountId)) })));
  });
  afterEach(() => warn.mockRestore());
  const monthsOf = (a: Date, b: Date) => {
    const out: string[] = [];
    let y = a.getUTCFullYear(), m = a.getUTCMonth();
    while (y < b.getUTCFullYear() || (y === b.getUTCFullYear() && m <= b.getUTCMonth())) {
      out.push(`${y}-${String(m + 1).padStart(2, "0")}`);
      if (++m === 12) (m = 0), y++;
    }
    return out;
  };
  const cellsOver = async (months: string[], now: Date) => {
    const cells: TargetDay[] = [];
    for (const mo of months) cells.push(...(await loadDailyTargetCalendar(gate, "creator", mo, now)).days);
    return cells;
  };

  for (const start of [new Date("2026-08-15T16:00:00Z"), new Date("2025-12-20T16:00:00Z")]) {
    it(`a pair-only legacy post from ${start.toISOString().slice(0, 10)}, copies 0..40 days apart: once, 7d == cells`, async () => {
      const bad: string[] = [];
      for (let gap = 0; gap <= 40; gap++) for (const firstWins of [true, false]) {
        vi.clearAllMocks();
        const t1 = start, t2 = new Date(start.getTime() + gap * 86_400_000);
        hrows = [
          hRow({ connectedAccountId: "A", platformPostId: "X", postedAt: t1, viewCount: firstWins ? 100 : 10 }),
          hRow({ connectedAccountId: "B", platform: "INSTAGRAM", platformPostId: "Y", postedAt: t2, viewCount: firstWins ? 10 : 100 }),
        ];
        hposts = [hPost({ scheduledAt: new Date(t1.getTime() - 3_600_000), targets: [pairTarget("A", "X"), pairTarget("B", "Y")] })];
        const now = new Date(t2.getTime() + 86_400_000);
        const total = (await cellsOver(monthsOf(t1, t2), now)).reduce((a, d) => a + d.posted, 0);
        if (total !== 1) bad.push(`gap ${gap} firstWins ${firstWins}: total ${total}`);
        const week = lastLocalDays(new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now), 7);
        const c7 = (await cellsOver(monthsOf(new Date(now.getTime() - 8 * 86_400_000), now), now))
          .filter((d) => week.includes(d.date)).reduce((a, d) => a + d.posted, 0);
        const d7 = await loadPostedInLastDays(gate, "creator", now);
        if (d7 !== c7) bad.push(`gap ${gap} firstWins ${firstWins}: d7 ${d7} cells ${c7}`);
        if (warn.mock.calls.length > 0) bad.push(`gap ${gap}: warned`);
      }
      expect(bad).toEqual([]);
    }, 120_000);
  }

  it("a superset post matching only by account, or only by platform id, is dropped and never followed", async () => {
    const t = new Date("2026-10-10T16:00:00Z");
    const far = hRow({ connectedAccountId: "C", platform: "INSTAGRAM", platformPostId: "Z", postedAt: new Date("2026-08-01T16:00:00Z"), viewCount: 1000 });
    hrows = [
      hRow({ connectedAccountId: "A", platformPostId: "X", postedAt: t }),
      hRow({ connectedAccountId: "B", platform: "INSTAGRAM", platformPostId: "Y", postedAt: t }),
      far,
    ];
    // Decoy (A, Y): the account matches one row, the platform id the other; not an exact pair.
    hposts = [hPost({ scheduledAt: new Date("2026-06-01T00:00:00Z"), targets: [
      pairTarget("A", "Y"),
      { connectedAccountId: "C", platformPostId: "Z", publishedAt: null, platformPost: { id: far.id }, facebookCrosspostPlatformPost: null },
    ] })];
    const oct = await loadDailyTargetCalendar(gate, "creator", "2026-10", new Date("2026-10-12T16:00:00Z"));
    expect(oct.days.find((d) => d.date === "2026-10-10")!.posted).toBe(2);
    const superset = mockPrisma.scheduledPost.findMany.mock.calls
      .map((c) => c[0].where).find((w: any) => w.OR?.some((o: any) => o.targets?.some?.platformPostId));
    expect(superset).toBeTruthy();
    expect(mockPrisma.platformPost.findMany.mock.calls.some((c) => JSON.stringify(c[0].where).includes(far.id))).toBe(false);
  });

  it("a second published post sharing a held post's pair is still found (Oct + Nov once)", async () => {
    // P1 holds x's pair; P2 carries the same pair AND y's: x and y are one video, best y (Oct 20).
    const x = hRow({ connectedAccountId: "A", platformPostId: "X", postedAt: new Date("2026-11-10T16:00:00Z"), viewCount: 10 });
    const y = hRow({ connectedAccountId: "B", platform: "INSTAGRAM", platformPostId: "Y", postedAt: new Date("2026-10-20T16:00:00Z"), viewCount: 100 });
    hrows = [x, y];
    hposts = [
      hPost({ scheduledAt: new Date("2026-11-10T16:00:00Z"), targets: [pairTarget("A", "X")] }),
      hPost({ scheduledAt: new Date("2026-10-20T16:00:00Z"), targets: [pairTarget("A", "X"), pairTarget("B", "Y")] }),
    ];
    const cells = await cellsOver(["2026-10", "2026-11"], new Date("2026-11-20T16:00:00Z"));
    expect(cells.reduce((a, d) => a + d.posted, 0)).toBe(1);
    expect(cells.find((d) => d.date === "2026-10-20")!.posted).toBe(1);
  });

  it("a post whose pair target is on a non-lens account does not join", async () => {
    const t = new Date("2026-10-10T16:00:00Z");
    hrows = [
      hRow({ connectedAccountId: "A", platformPostId: "X", postedAt: t }),
      hRow({ connectedAccountId: "OTHER", platformPostId: "X", postedAt: new Date("2026-09-01T16:00:00Z"), viewCount: 999 }),
    ];
    hposts = [hPost({ scheduledAt: new Date("2026-09-01T16:00:00Z"), targets: [pairTarget("OTHER", "X", new Date("2026-09-01T16:00:00Z"))] })];
    const now = new Date("2026-10-12T16:00:00Z");
    expect((await loadDailyTargetCalendar(gate, "creator", "2026-10", now)).days.find((d) => d.date === "2026-10-10")!.posted).toBe(1);
    expect((await loadDailyTargetCalendar(gate, "creator", "2026-09", now)).days.reduce((a, d) => a + d.posted, 0)).toBe(0);
  });

  for (const skewDays of [0, 1, 2]) {
    it(`a rail copy ${skewDays}d apart, UnifiedVideo-linked to a far TikTok copy: once`, async () => {
      const t = new Date("2026-11-02T16:00:00Z");
      hrows = [
        hRow({ connectedAccountId: "B", platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/KKK/", postedAt: t, viewCount: 5 }),
        hRow({ connectedAccountId: "C", platform: "INSTAGRAM", permalinkUrl: "https://instagram.com/p/KKK", postedAt: new Date(t.getTime() + skewDays * 86_400_000), viewCount: 5, unifiedVideoLink: { unifiedVideoId: "uv" } }),
        hRow({ connectedAccountId: "A", postedAt: new Date("2026-10-01T16:00:00Z"), viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      ];
      const cells = await cellsOver(["2026-10", "2026-11"], new Date("2026-11-20T16:00:00Z"));
      expect(cells.reduce((a, d) => a + d.posted, 0)).toBe(1);
    });
  }

  it("finds a FACEBOOK row's rail copy on an INSTAGRAM partner account (holders by row platform, not account platform)", async () => {
    // B is an INSTAGRAM partner account that boosted refresh writes FACEBOOK rows onto.
    // The FB pair is Oct 1; the TikTok copy (Nov 15) is all the November read holds.
    const t = new Date("2026-10-01T16:00:00Z");
    hrows = [
      hRow({ connectedAccountId: "C", platform: "FACEBOOK", permalinkUrl: "https://www.facebook.com/reel/777", postedAt: t, viewCount: 5, unifiedVideoLink: { unifiedVideoId: "uv" } }),
      hRow({ connectedAccountId: "B", platform: "FACEBOOK", permalinkUrl: "https://facebook.com/reel/777/", postedAt: t, viewCount: 50, excludeFromEarnings: true }),
      hRow({ connectedAccountId: "A", postedAt: new Date("2026-11-15T16:00:00Z"), viewCount: 20, unifiedVideoLink: { unifiedVideoId: "uv" } }),
    ];
    const oct = await cellsOver(["2026-10"], new Date("2026-11-20T16:00:00Z"));
    mockPrisma.platformPost.findMany.mockClear();
    const nov = await cellsOver(["2026-11"], new Date("2026-11-20T16:00:00Z"));
    expect([...oct, ...nov].reduce((a, d) => a + d.posted, 0)).toBe(1);
    const scan = mockPrisma.platformPost.findMany.mock.calls.map((c) => c[0].where).find((w: any) => w.platform === "FACEBOOK");
    expect(scan.connectedAccountId.in.sort()).toEqual(["B", "C"]);
  });

  it("a creator with one account per row platform sends no rail scan", async () => {
    LENS = new Set(["A", "B"]);
    hrows = [
      hRow({ connectedAccountId: "B", platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/Q1/", postedAt: new Date("2026-11-02T16:00:00Z") }),
      hRow({ connectedAccountId: "A", permalinkUrl: "https://www.tiktok.com/@x/video/123", postedAt: new Date("2026-11-02T17:00:00Z") }),
    ];
    await loadPostedInLastDays(gate, "creator", new Date("2026-11-03T16:00:00Z"));
    expect(mockPrisma.platformPost.findMany.mock.calls.some((c) => c[0].where.platform)).toBe(false);
  });

  it("a six-hop mixed chain (UnifiedVideo, rail, UnifiedVideo, pair post, UnifiedVideo) needs a seventh round: it warns at the cap", async () => {
    const base = new Date("2026-11-02T16:00:00Z");
    const ago = (d: number) => new Date(base.getTime() - d * 86_400_000);
    hrows = [
      hRow({ id: "w", connectedAccountId: "A", postedAt: base, unifiedVideoLink: { unifiedVideoId: "u1" } }),
      hRow({ id: "a", connectedAccountId: "B", platform: "INSTAGRAM", permalinkUrl: "https://instagram.com/reel/K1", postedAt: ago(20), unifiedVideoLink: { unifiedVideoId: "u1" } }),
      hRow({ id: "b", connectedAccountId: "C", platform: "INSTAGRAM", permalinkUrl: "https://instagram.com/reel/K1", postedAt: ago(20), unifiedVideoLink: { unifiedVideoId: "u2" } }),
      hRow({ id: "c", connectedAccountId: "A", platformPostId: "PC", postedAt: ago(25), unifiedVideoLink: { unifiedVideoId: "u2" } }),
      hRow({ id: "d", connectedAccountId: "B", platform: "INSTAGRAM", platformPostId: "PD", postedAt: ago(30), unifiedVideoLink: { unifiedVideoId: "u3" } }),
      hRow({ id: "e", connectedAccountId: "A", postedAt: ago(35), viewCount: 999, unifiedVideoLink: { unifiedVideoId: "u3" } }),
    ];
    hposts = [hPost({ scheduledAt: ago(25), targets: [pairTarget("A", "PC"), pairTarget("B", "PD")] })];
    const now = new Date("2026-11-03T16:00:00Z");
    const week = lastLocalDays("2026-11-03", 7);
    const c7 = (await cellsOver(["2026-10", "2026-11"], now)).filter((d) => week.includes(d.date)).reduce((a, d) => a + d.posted, 0);
    expect(await loadPostedInLastDays(gate, "creator", now)).toBe(c7);
    // Round 6 would only ask the leaf e for its posts; the cap stops first and says so.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("after 6 rounds"));
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
