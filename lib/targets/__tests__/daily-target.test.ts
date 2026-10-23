/**
 * The daily target's ONE "done today" definition (lib/targets/daily-target.ts)
 * and the local-time plumbing the reminders run on. Pure: no database. The
 * query-side filters (empty planner rows, drafts, failed / cancelled posts,
 * disconnected accounts) are proven against a real database in
 * __tests__/qa/daily-target/dt-01-count-and-scope.test.ts.
 */
import { describe, it, expect } from "vitest";
import {
  resolveTimeZone,
  isValidTimeZone,
  tallyDone,
  zonedClock,
  zonedDayWindow,
  type RipplePostRow,
  type SyncedVideoRow,
} from "@/lib/targets/daily-target";
import { dailyTargetKey, dueSlot, parseDailyTargetKey } from "@/lib/targets/daily-target-reminders";
import { approxMoney, buildDailyTargetCheck, buildDailyTargetMorning } from "@/lib/email/daily-target";

const DAY = { start: new Date("2026-10-22T04:00:00Z"), end: new Date("2026-10-23T04:00:00Z") }; // ET day
const DEALS = [{ id: "deal-a", ...DAY }, { id: "deal-b", ...DAY }];

let n = 0;
function synced(over: Partial<SyncedVideoRow> & { deal?: string }): SyncedVideoRow {
  n++;
  const { deal = "deal-a", ...rest } = over;
  return {
    id: `pp-${n}`,
    platform: "TIKTOK",
    platformPostId: `tt-${n}`,
    permalinkUrl: null,
    connectedAccountId: `acc-${deal}`,
    viewCount: 10,
    postedAt: new Date("2026-10-22T15:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    manualEarningsOverride: null,
    paymentPerVideoSnapshot: null,
    unifiedVideoLink: null,
    connectedAccount: { campaignId: deal },
    ...rest,
  };
}
function ripple(over: Partial<RipplePostRow> = {}): RipplePostRow {
  return {
    campaignId: "deal-a",
    status: "SCHEDULED",
    scheduledAt: new Date("2026-10-22T22:00:00Z"),
    targets: [{ connectedAccountId: "acc-deal-a", platformPostId: null, publishedAt: null, platformPost: null, facebookCrosspostPlatformPost: null }],
    ...over,
  };
}
/** 14:00 in New York, the CHECK_1 tick. */
const NOW = new Date("2026-10-22T18:00:00Z");
const done = (s: SyncedVideoRow[], r: RipplePostRow[] = [], now = NOW) => Object.fromEntries(tallyDone(DEALS, s, r, now));

describe("tallyDone — what counts as a video done today", () => {
  it("counts a posted video and a Ripple post scheduled for later today", () => {
    expect(done([synced({})], [ripple()])).toEqual({ "deal-a": 2, "deal-b": 0 });
  });

  it("counts a video cross-posted to several platforms once (one UnifiedVideo group)", () => {
    const g = { unifiedVideoLink: { unifiedVideoId: "uv-1" } };
    expect(done([synced({ ...g }), synced({ ...g, platform: "INSTAGRAM" }), synced({ ...g, platform: "YOUTUBE" })])["deal-a"]).toBe(1);
  });

  it("counts a Ripple post that published and synced once, via its PlatformPost link", () => {
    const pp = synced({});
    const post = ripple({
      status: "PUBLISHED",
      targets: [{ connectedAccountId: pp.connectedAccountId, platformPostId: pp.platformPostId, publishedAt: pp.postedAt, platformPost: { id: pp.id }, facebookCrosspostPlatformPost: null }],
    });
    expect(done([pp], [post])["deal-a"]).toBe(1);
  });

  it("matches a synced Ripple post by (account, platform id) when the link row is missing", () => {
    const pp = synced({});
    const post = ripple({
      status: "PUBLISHED",
      targets: [{ connectedAccountId: pp.connectedAccountId, platformPostId: pp.platformPostId, publishedAt: pp.postedAt, platformPost: null, facebookCrosspostPlatformPost: null }],
    });
    expect(done([pp], [post])["deal-a"]).toBe(1);
  });

  it("one Ripple post whose two platforms synced into two unlinked groups is still one video", () => {
    const tt = synced({});
    const ig = synced({ platform: "INSTAGRAM", connectedAccountId: "acc-deal-a-ig" });
    const post = ripple({
      status: "PUBLISHED",
      targets: [
        { connectedAccountId: tt.connectedAccountId, platformPostId: tt.platformPostId, publishedAt: tt.postedAt, platformPost: { id: tt.id }, facebookCrosspostPlatformPost: null },
        { connectedAccountId: ig.connectedAccountId, platformPostId: ig.platformPostId, publishedAt: ig.postedAt, platformPost: { id: ig.id }, facebookCrosspostPlatformPost: null },
      ],
    });
    expect(done([tt, ig], [post])["deal-a"]).toBe(1);
  });

  it("counts a cross-rail copy of one clip once", () => {
    const url = "https://www.instagram.com/reel/ABC123/";
    expect(
      done([
        synced({ platform: "INSTAGRAM", permalinkUrl: url, connectedAccountId: "acc-pfm" }),
        synced({ platform: "INSTAGRAM", permalinkUrl: url, connectedAccountId: "acc-partner" }),
      ])["deal-a"],
    ).toBe(1);
  });

  it("counts a PUBLISHED Ripple post that has not synced yet, by publish time", () => {
    const post = ripple({
      status: "PUBLISHED",
      scheduledAt: new Date("2026-10-22T03:30:00Z"), // yesterday, local
      targets: [{ connectedAccountId: "acc-deal-a", platformPostId: "tt-x", publishedAt: new Date("2026-10-22T04:10:00Z"), platformPost: null, facebookCrosspostPlatformPost: null }],
    });
    expect(done([], [post])["deal-a"]).toBe(1);
  });

  it("does not count a synced Ripple post whose PlatformPost is not today's", () => {
    const post = ripple({
      status: "PUBLISHED",
      targets: [{ connectedAccountId: "acc-deal-a", platformPostId: "old", publishedAt: new Date("2026-10-22T15:00:00Z"), platformPost: { id: "pp-elsewhere" }, facebookCrosspostPlatformPost: null }],
    });
    expect(done([], [post])["deal-a"]).toBe(0);
  });

  it("does not count a post stuck SCHEDULED / PUBLISHING well past its time", () => {
    const at = (iso: string, status: RipplePostRow["status"] = "SCHEDULED") => ripple({ status, scheduledAt: new Date(iso) });
    expect(done([], [at("2026-10-22T13:00:00Z")])["deal-a"]).toBe(0); // 09:00, still SCHEDULED at 14:00
    expect(done([], [at("2026-10-22T13:00:00Z", "PUBLISHING")])["deal-a"]).toBe(0);
    expect(done([], [at("2026-10-22T17:30:00Z")])["deal-a"]).toBe(1); // 13:30: inside the hour of grace
    expect(done([], [at("2026-10-22T22:00:00Z")])["deal-a"]).toBe(1); // later today
    // The same 09:00 post counted while it was still on time.
    expect(done([], [at("2026-10-22T13:00:00Z")], new Date("2026-10-22T12:00:00Z"))["deal-a"]).toBe(1);
  });

  it("keeps each deal to itself: over-delivery on one never offsets another", () => {
    expect(done([synced({}), synced({}), synced({})])).toEqual({ "deal-a": 3, "deal-b": 0 });
  });

  it("only counts inside the deal's local day ([start, end))", () => {
    const rows = [
      synced({ postedAt: new Date("2026-10-22T03:59:59Z") }),
      synced({ postedAt: new Date("2026-10-22T04:00:00Z") }),
      synced({ postedAt: new Date("2026-10-23T04:00:00Z") }),
    ];
    expect(done(rows, [ripple({ scheduledAt: new Date("2026-10-23T04:00:00Z") })])["deal-a"]).toBe(1);
  });

  it("dates and owns a group by its most-viewed row", () => {
    const g = { unifiedVideoLink: { unifiedVideoId: "uv-2" } };
    const rows = [
      synced({ ...g, viewCount: 5, postedAt: new Date("2026-10-22T10:00:00Z") }),
      synced({ ...g, viewCount: 500, postedAt: new Date("2026-10-21T10:00:00Z"), platform: "INSTAGRAM" }),
    ];
    expect(done(rows)["deal-a"]).toBe(0);
  });
});

describe("time zones", () => {
  it("resolves User.timezone, then the Drive folder's zone, then America/New_York", () => {
    expect(resolveTimeZone("Asia/Tokyo", "Europe/Paris")).toBe("Asia/Tokyo");
    expect(resolveTimeZone(null, "Europe/Paris")).toBe("Europe/Paris");
    expect(resolveTimeZone("Not/AZone", null)).toBe("America/New_York");
    expect(isValidTimeZone("America/Chicago")).toBe(true);
    expect(isValidTimeZone("Mars/Base")).toBe(false);
  });

  it("gives each zone its own local day and hour for one instant", () => {
    const at = new Date("2026-10-22T23:30:00Z");
    expect(zonedClock(at, "America/Los_Angeles")).toEqual({ day: "2026-10-22", hour: 16 });
    expect(zonedClock(at, "Asia/Tokyo")).toEqual({ day: "2026-10-23", hour: 8 });
  });

  it("is DST-correct: a 25-hour fall-back day and a 23-hour spring-forward day", () => {
    const fall = zonedDayWindow("2026-11-01", "America/New_York");
    expect(fall.start.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(fall.end.toISOString()).toBe("2026-11-02T05:00:00.000Z");
    const spring = zonedDayWindow("2026-03-08", "America/New_York");
    expect((spring.end.getTime() - spring.start.getTime()) / 3_600_000).toBe(23);
    // 08:00 local is 13:00 UTC in winter and 12:00 UTC in summer.
    expect(zonedClock(new Date("2026-11-02T13:00:00Z"), "America/New_York").hour).toBe(8);
    expect(zonedClock(new Date("2026-10-22T12:00:00Z"), "America/New_York").hour).toBe(8);
  });

  it("starts a day whose midnight a DST jump skips at the end of the gap", () => {
    // America/Santiago springs forward at 00:00 on 2026-09-06 (00:00 -> 01:00).
    const w = zonedDayWindow("2026-09-06", "America/Santiago");
    expect(w.start.toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(zonedClock(w.start, "America/Santiago")).toEqual({ day: "2026-09-06", hour: 1 });
    expect(zonedClock(new Date(w.start.getTime() - 1), "America/Santiago").day).toBe("2026-09-05");
    // The day before ends where this one starts: no hour counted twice.
    expect(zonedDayWindow("2026-09-05", "America/Santiago").end.toISOString()).toBe(w.start.toISOString());
  });
});

describe("slots", () => {
  it("runs a slot in its own local hour or the hour after, never later", () => {
    expect([7, 8, 9, 10].map(dueSlot)).toEqual([null, "MORNING", "MORNING", null]);
    expect([13, 14, 15, 16].map(dueSlot)).toEqual([null, "CHECK_1", "CHECK_1", null]);
    expect([18, 19, 20, 21].map(dueSlot)).toEqual([null, "CHECK_2", "CHECK_2", null]);
  });

  it("keys one message per creator, local day and slot", () => {
    const key = dailyTargetKey("cuser1", "2026-10-22", "CHECK_1");
    expect(key).toBe("daily-target:cuser1:2026-10-22:CHECK_1");
    expect(parseDailyTargetKey(key)).toEqual({ userId: "cuser1", day: "2026-10-22", slot: "CHECK_1" });
    expect(parseDailyTargetKey("daily-target:cuser1:2026-10-22:LUNCH")).toBeNull();
    expect(parseDailyTargetKey("warmup-reminder:x")).toBeNull();
    // Inherited keys are not slots.
    expect(parseDailyTargetKey("daily-target:cuser1:2026-10-22:toString")).toBeNull();
    expect(parseDailyTargetKey("daily-target:cuser1:2026-10-22:constructor")).toBeNull();
  });
});

describe("money copy", () => {
  it("rounds to whole dollars, and says nothing under a dollar", () => {
    expect(approxMoney(65.2)).toBe("~$65");
    expect(approxMoney(1200)).toBe("~$1,200");
    expect(approxMoney(0.4)).toBeNull();
  });

  const line = (name: string, short: number, rate: number) => ({ name, target: short, done: 0, short, rate });

  it("drops a sub-dollar stake instead of showing a trivial ~$0.40", () => {
    const morning = buildDailyTargetMorning([line("Phrasely", 1, 0.4), line("Glow Serum", 2, 32.5)])!;
    expect(morning.html).toContain("1 video</div>");
    expect(morning.html).toContain("2 videos · worth ~$65");
    expect(morning.html).not.toContain("$0");
    const check = buildDailyTargetCheck([line("Phrasely", 1, 0.4)])!;
    expect(check.body).toBe("Phrasely: 1 more");
  });

  it("says 'a video' when one video in all is owed", () => {
    expect(buildDailyTargetCheck([line("Glow Serum", 1, 65)])!.title).toBe("1 UGC deal still needs a video today");
    expect(buildDailyTargetMorning([line("Glow Serum", 1, 65)])!.subject).toBe("1 UGC deal needs a video today");
    expect(buildDailyTargetCheck([line("A", 1, 5), line("B", 1, 5)])!.title).toBe("2 UGC deals still need videos today");
    expect(buildDailyTargetCheck([line("A", 2, 5)])!.title).toBe("1 UGC deal still needs videos today");
  });
});
