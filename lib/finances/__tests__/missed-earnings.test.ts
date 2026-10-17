/**
 * Money Lost: the missed daily-target ESTIMATE (computeMissedEarnings).
 * Pinned (owner ruling 2026-10-17):
 *  - missed(deal, day) = max(0, dailyVideos - posts on that deal that day)
 *  - rate: deal's 30-day average per video, else overall average, else 0
 *  - a 0 rate keeps the missed count and shows NO dollars
 *  - paused / archived / not-yet-joined deals and today never count
 *  - local day keys, including the Nov 1 2026 DST change in New York
 *  - one deal's over-delivery never offsets another deal's miss
 */
process.env.TZ = "America/New_York";

import { describe, it, expect } from "vitest";
import {
  buildEarningsCalendar,
  computeMissedEarnings,
  isDealActiveOnDay,
  type CalendarContentRow,
  type CalendarDealTarget,
  type CalendarEarningRow,
} from "@/lib/finances/earnings-calendar";

function target(p: Partial<CalendarDealTarget> = {}): CalendarDealTarget {
  return {
    campaignId: "A",
    dailyVideos: 1,
    createdAt: "2026-07-01T12:00:00",
    archivedAt: null,
    paysPerVideo: true,
    ...p,
  };
}

function money(
  postedAt: string,
  totalEarned: number,
  campaignId = "A",
  extra: Partial<CalendarEarningRow> = {},
): CalendarEarningRow {
  return {
    campaignId,
    campaignName: campaignId,
    description: "clip",
    postedAt,
    totalViews: 100,
    basePay: totalEarned,
    cpm: 0,
    bonus: 0,
    totalEarned,
    tier: null,
    excluded: false,
    ...extra,
  };
}

function post(postedAt: string, campaignId = "A"): CalendarContentRow {
  return {
    postedAt,
    campaignId,
    totalViews: 100,
    campaignName: campaignId,
    description: "clip",
  };
}

const NOW = new Date("2026-08-20T15:00:00");

function run(args: {
  targets: CalendarDealTarget[];
  rows?: CalendarEarningRow[];
  posts?: CalendarContentRow[];
  month?: string;
  now?: Date;
}) {
  return computeMissedEarnings({
    month: args.month ?? "2026-08",
    targets: args.targets,
    rows: args.rows ?? [],
    contentRows: args.posts ?? [],
    now: args.now ?? NOW,
  });
}

describe("computeMissedEarnings", () => {
  it("prices each deal's shortfall at that deal's own average per video", () => {
    const loss = run({
      targets: [target({ dailyVideos: 3 })],
      rows: [money("2026-08-08T10:00:00", 20), money("2026-08-08T11:00:00", 40)],
      posts: [post("2026-08-10T10:00:00")],
    });
    // Aug 10: 3 - 1 = 2 missed at (20 + 40) / 2 = $30.
    expect(loss.days.get("2026-08-10")).toEqual({ missed: 2, amount: 60 });
  });

  it("falls back to the overall average when the deal has no priced videos in the window", () => {
    const loss = run({
      targets: [target({ campaignId: "A" }), target({ campaignId: "B" })],
      rows: [money("2026-08-09T10:00:00", 50, "A")],
      posts: [post("2026-08-10T10:00:00", "A")],
    });
    // B has no rows: overall average (A's $50) prices B's single miss.
    expect(loss.days.get("2026-08-10")).toEqual({ missed: 1, amount: 50 });
  });

  it("with no rate anywhere keeps the missed count and shows no dollars", () => {
    const loss = run({ targets: [target({ dailyVideos: 2 })] });
    expect(loss.days.get("2026-08-10")).toEqual({ missed: 2, amount: null });
    expect(loss.total).toBe(0);
    expect(loss.missed).toBeGreaterThan(0);
  });

  it("never prices a deal that pays nothing per video at another deal's rate", () => {
    const loss = run({
      targets: [target({ campaignId: "A" }), target({ campaignId: "FREE", paysPerVideo: false })],
      rows: [money("2026-08-09T10:00:00", 50, "A")],
      posts: [post("2026-08-10T10:00:00", "A")],
    });
    expect(loss.days.get("2026-08-10")).toEqual({ missed: 1, amount: null });
  });

  it("uses only the trailing 30 local days ending on the priced day", () => {
    const loss = run({
      targets: [target()],
      rows: [
        money("2026-07-11T10:00:00", 999), // day -30 from Aug 10: out
        money("2026-07-12T10:00:00", 10), // day -29: in
      ],
    });
    expect(loss.days.get("2026-08-10")?.amount).toBe(10);
  });

  it("excluded and unknown readings price nothing", () => {
    const loss = run({
      targets: [target()],
      rows: [
        money("2026-08-09T10:00:00", 40),
        money("2026-08-09T11:00:00", 0, "A", { excluded: true }),
        money("2026-08-09T12:00:00", 0, "A", { totalViews: 0 }),
      ],
    });
    expect(loss.days.get("2026-08-10")?.amount).toBe(40);
  });

  it("skips paused, archived and not-yet-joined days", () => {
    const loss = run({
      targets: [
        target({ campaignId: "PAUSED", dailyVideos: 0 }),
        target({ campaignId: "ARCH", archivedAt: "2026-08-05T09:00:00" }),
        target({ campaignId: "NEW", createdAt: "2026-08-15T22:00:00" }),
      ],
    });
    // ARCH counts Aug 1-4 only; NEW counts from Aug 16 (first FULL day).
    expect(loss.days.get("2026-08-04")?.missed).toBe(1);
    expect(loss.days.get("2026-08-05")).toBeUndefined();
    expect(loss.days.get("2026-08-15")).toBeUndefined();
    expect(loss.days.get("2026-08-16")?.missed).toBe(1);
    expect(loss.missed).toBe(4 + 4); // Aug 1-4 (ARCH) + Aug 16-19 (NEW)
  });

  it("isDealActiveOnDay mirrors the campaign-trends gates for one day", () => {
    expect(isDealActiveOnDay(target({ dailyVideos: 0 }), "2026-08-10")).toBe(false);
    expect(isDealActiveOnDay(target({ createdAt: "2026-08-10T00:01:00" }), "2026-08-10")).toBe(false);
    expect(isDealActiveOnDay(target({ createdAt: "2026-08-09T23:59:00" }), "2026-08-10")).toBe(true);
    expect(isDealActiveOnDay(target({ archivedAt: "2026-08-10T23:00:00" }), "2026-08-10")).toBe(false);
    expect(isDealActiveOnDay(target({ archivedAt: "2026-08-11T00:30:00" }), "2026-08-10")).toBe(true);
  });

  it("never counts today or the future as lost, and reports today's live shortfall", () => {
    const loss = run({
      targets: [target({ dailyVideos: 3 })],
      rows: [money("2026-08-19T10:00:00", 12)],
      posts: [post("2026-08-20T09:00:00")],
    });
    expect(loss.days.has("2026-08-20")).toBe(false);
    expect(loss.days.has("2026-08-25")).toBe(false);
    expect(loss.today).toEqual({ missed: 2, amount: 24 });
  });

  it("has no today block for a past month", () => {
    const loss = run({ targets: [target()], month: "2026-07" });
    expect(loss.today).toBeNull();
    expect(loss.days.get("2026-07-31")?.missed).toBe(1);
  });

  it("buckets by New York local day across the Nov 1 2026 DST change", () => {
    const now = new Date("2026-11-05T12:00:00");
    const loss = run({
      month: "2026-11",
      now,
      targets: [target({ createdAt: "2026-10-01T12:00:00" })],
      rows: [money("2026-10-20T12:00:00", 10)],
      posts: [
        // 23:30 EST on Nov 1 is 04:30Z on Nov 2: still Nov 1 locally.
        post("2026-11-02T04:30:00Z"),
        // 00:30 EST on Nov 3 is 05:30Z on Nov 3.
        post("2026-11-03T05:30:00Z"),
      ],
    });
    expect(loss.days.has("2026-11-01")).toBe(false);
    expect(loss.days.get("2026-11-02")).toEqual({ missed: 1, amount: 10 });
    expect(loss.days.has("2026-11-03")).toBe(false);
    expect(loss.days.get("2026-11-04")).toEqual({ missed: 1, amount: 10 });
    expect([...loss.days.keys()]).toEqual(["2026-11-02", "2026-11-04"]);
  });

  it("sums two deals posted on the same day, each against its own target", () => {
    const loss = run({
      targets: [target({ campaignId: "A", dailyVideos: 2 }), target({ campaignId: "B", dailyVideos: 2 })],
      rows: [money("2026-08-09T10:00:00", 10, "A"), money("2026-08-09T10:00:00", 30, "B")],
      posts: [post("2026-08-10T10:00:00", "A"), post("2026-08-10T11:00:00", "B")],
    });
    expect(loss.days.get("2026-08-10")).toEqual({ missed: 2, amount: 40 });
  });

  it("over-delivery on one deal never offsets another deal's miss", () => {
    const loss = run({
      targets: [target({ campaignId: "A" }), target({ campaignId: "B" })],
      rows: [money("2026-08-09T10:00:00", 10, "A"), money("2026-08-09T10:00:00", 30, "B")],
      posts: [
        post("2026-08-10T10:00:00", "A"),
        post("2026-08-10T11:00:00", "A"),
        post("2026-08-10T12:00:00", "A"),
      ],
    });
    expect(loss.days.get("2026-08-10")).toEqual({ missed: 1, amount: 30 });
  });

  it("rounds each day to cents and the month total is the sum of its days", () => {
    const loss = run({
      targets: [target()],
      rows: [
        money("2026-07-25T10:00:00", 10),
        money("2026-07-25T11:00:00", 10),
        money("2026-07-25T12:00:00", 0.01),
      ],
    });
    // (20.01 / 3) = 6.67 per missed day.
    expect(loss.days.get("2026-08-01")?.amount).toBe(6.67);
    const sum = [...loss.days.values()].reduce((s, d) => s + (d.amount ?? 0), 0);
    expect(loss.total).toBe(Math.round(sum * 100) / 100);
  });
});

describe("buildEarningsCalendar with a loss", () => {
  it("puts the loss on completed days only and keeps it out of the money totals", () => {
    const loss = run({
      targets: [target()],
      rows: [money("2026-08-09T10:00:00", 40)],
      posts: [post("2026-08-09T10:00:00")],
    });
    const model = buildEarningsCalendar({
      rows: [money("2026-08-09T10:00:00", 40)],
      lines: [],
      month: "2026-08",
      now: NOW,
      loss,
    });
    const day = (d: string) => model.days.find((x) => x.date === d)!;
    expect(day("2026-08-09").lost).toBeNull();
    expect(day("2026-08-10").lost).toEqual({ missed: 1, amount: 40 });
    expect(day("2026-08-20").lost).toBeNull(); // today
    expect(model.sidebar.thisMonth).toBe(40);
    expect(model.loss?.today).toEqual({ missed: 1, amount: 40 });
  });
});
