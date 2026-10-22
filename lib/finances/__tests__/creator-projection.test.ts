/**
 * projectCreatorIncome — the ONE projection the daily rundown may print.
 *
 * The number must be the same one the creator reads on their finances page, so
 * this exercises the real `buildProjection` (only prisma is mocked). The cases
 * that matter are the money ones: underivable must come back null so the digest
 * omits the line, and a real zero must stay a real zero.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    campaign: { findMany: vi.fn() },
    creatorPaymentOverride: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  buildProjection,
  projectCreatorIncome,
} from "@/lib/finances/creator-projection";

const CID = "creator1";
// Mid-month so the month window is longer than the day window.
const NOW = new Date("2026-07-15T08:00:00.000Z");

function campaign(over: Record<string, unknown> = {}) {
  return {
    id: "camp1",
    name: "Composio",
    brandId: "brand1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    dailyVideos: 3,
    archivedAt: null,
    paymentPerVideo: new Prisma.Decimal(10),
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "HIGHEST",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.creatorPaymentOverride.findMany.mockResolvedValue([]);
});

describe("projectCreatorIncome", () => {
  // Owner, 2026-10-21: "it should be doing base pay * vid target * 30 days".
  it("month = dailyVideos x rate x a flat 30 days; day = its OWN window", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([campaign()]);
    const p = await projectCreatorIncome(CID, NOW);
    // July has 31 days, but a month is 30: 3 videos x $10 x 30 = $900.
    // Today: 3 x $10 = $30.
    expect(p).toEqual({ monthly: 900, daily: 30 });
    // A deal created mid-month still projects the full 30 days.
    prismaMock.campaign.findMany.mockResolvedValue([
      campaign({ createdAt: new Date("2026-07-10T00:00:00.000Z") }),
    ]);
    const young = await projectCreatorIncome(CID, NOW);
    expect(young).toEqual({ monthly: 900, daily: 30 });
  });

  it("returns null when the creator has NO campaigns (underivable, never $0)", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([]);
    expect(await projectCreatorIncome(CID, NOW)).toBeNull();
    // Nothing to project → never even reaches the override query.
    expect(prismaMock.creatorPaymentOverride.findMany).not.toHaveBeenCalled();
  });

  it("returns null when no campaign has a base pay rate (underivable, never $0)", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([
      campaign({ paymentPerVideo: null }),
      campaign({ id: "camp2", name: "Other", paymentPerVideo: null }),
    ]);
    expect(await projectCreatorIncome(CID, NOW)).toBeNull();
  });

  it("a KNOWN rate with no posting cadence is a real $0, not underivable", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([campaign({ dailyVideos: 0 })]);
    expect(await projectCreatorIncome(CID, NOW)).toEqual({ monthly: 0, daily: 0 });
  });

  it("skips the org ROOT program row (it is the brand's campaign, not the creator's)", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([
      campaign({ id: "root", brandId: CID }),
    ]);
    expect(await projectCreatorIncome(CID, NOW)).toBeNull();
  });

  it("only rate-bearing campaigns contribute; a rate-less one adds nothing", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([
      campaign(),
      campaign({ id: "camp2", name: "Unpaid", paymentPerVideo: null, dailyVideos: 5 }),
    ]);
    expect(await projectCreatorIncome(CID, NOW)).toEqual({ monthly: 900, daily: 30 });
  });

  it("never projects a master template, like the calendar's active-deal scope", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([
      campaign(),
      campaign({ id: "master", name: "Template", isMaster: true, dailyVideos: 51 }),
    ]);
    expect(await projectCreatorIncome(CID, NOW)).toEqual({ monthly: 900, daily: 30 });
    // The digest selects the flag it filters on.
    expect(prismaMock.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ isMaster: true }) }),
    );
  });

  it("never asks the database for archived campaigns", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([]);
    await projectCreatorIncome(CID, NOW);
    expect(prismaMock.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: CID, archivedAt: null } }),
    );
  });
});

describe("buildProjection over a bounded month", () => {
  const JUNE = {
    projStart: new Date("2026-06-01T00:00:00.000Z"),
    projEnd: new Date("2026-06-30T23:59:59.999Z"),
  };
  const run = (archivedAt: Date | null, window = JUNE) =>
    buildProjection({
      userId: CID,
      campaigns: [campaign({ archivedAt })] as never,
      granularity: "month",
      ...window,
      currentByCampaign: new Map(),
      now: NOW,
    });

  // Owner, 2026-10-21: a month is a flat 30 days, so a deal archived inside
  // it still counts 30 (no proration by archive date).
  it("counts a deal archived since then for the flat 30 days", async () => {
    // Archived Jun 10 00:00 UTC: still 30 days x 3 x $10 = $900.
    const p = await run(new Date("2026-06-10T00:00:00.000Z"));
    expect(p.totals.projected).toBe(900);
    expect(p.buckets.reduce((s, b) => s + b.projected, 0)).toBe(900);
  });

  it("still skips a deal archived before the window opened", async () => {
    const p = await run(new Date("2026-05-20T00:00:00.000Z"));
    expect(p.totals.projected).toBe(0);
  });

  // Review F6 (2026-10-20): the open current month dropped a deal archived
  // mid-month while its earnings still counted, so earned > projected on the
  // calendar's default view.
  it("an open window (this month) counts a deal archived inside it", async () => {
    const p = await run(new Date("2026-07-10T00:00:00.000Z"), {
      projStart: new Date("2026-07-01T00:00:00.000Z"),
      projEnd: new Date("2026-07-31T23:59:59.999Z"),
    });
    // Flat 30 days x 3 x $10.
    expect(p.totals.projected).toBe(900);
  });

  // Review F6 (2026-10-20, round 3): the campaign page's outlook
  // (CampaignIncomeOutlook, projGranularity=month) reads the deal's OWN
  // byCampaign line. A deal archived this month now gets a prorated line
  // there, matching /finances, where before it had none.
  it("the campaign-page outlook's line for a deal archived this month is dailyVideos x 30", async () => {
    const p = await run(new Date("2026-07-10T00:00:00.000Z"), {
      projStart: new Date("2026-07-01T00:00:00.000Z"),
      projEnd: new Date("2026-07-31T23:59:59.999Z"),
    });
    const line = p.byCampaign.find((l) => l.campaignId === "camp1");
    expect(line?.projected).toBe(900);
    expect(line?.maxPosts).toBe(90);
  });

  const runLive = (
    granularity: "month" | "week" | "year" | "custom",
    projStart: Date,
    projEnd: Date,
    over: Record<string, unknown> = {},
  ) =>
    buildProjection({
      userId: CID,
      campaigns: [campaign(over)] as never,
      granularity,
      projStart,
      projEnd,
      currentByCampaign: new Map(),
      now: NOW,
    });

  it("a deal created mid-month projects 30 x daily x base (no start proration)", async () => {
    // The owner's capture: a deal created Oct 7, 5/day at $65.
    const p = await runLive(
      "month",
      new Date("2026-10-01T00:00:00.000Z"),
      new Date("2026-10-31T23:59:59.999Z"),
      { createdAt: new Date("2026-10-07T15:00:00.000Z"), dailyVideos: 5, paymentPerVideo: new Prisma.Decimal(65) },
    );
    expect(p.byCampaign[0].maxPosts).toBe(150);
    expect(p.totals.projected).toBe(9750); // 150 x $65
  });

  it("a 31-day and a 28-day month both use 30, and the weekly bars sum to it", async () => {
    const oct = await runLive("month", new Date("2026-10-01T00:00:00.000Z"), new Date("2026-10-31T23:59:59.999Z"), { paymentPerVideo: new Prisma.Decimal(7) });
    const feb = await runLive("month", new Date("2027-02-01T00:00:00.000Z"), new Date("2027-02-28T23:59:59.999Z"), { paymentPerVideo: new Prisma.Decimal(7) });
    // 3/day x 30 x $7 = $630 either way.
    expect(oct.totals.projected).toBe(630);
    expect(feb.totals.projected).toBe(630);
    expect(oct.totals.maxPosts).toBe(90);
    expect(feb.totals.maxPosts).toBe(90);
    // 630 x 7/31 is not a whole cent: the cumulative rounding still sums exactly.
    const sumCents = (b: { projected: number }[]) =>
      b.reduce((s, x) => s + Math.round(x.projected * 100), 0);
    expect(sumCents(oct.buckets)).toBe(63000);
    expect(sumCents(feb.buckets)).toBe(63000);
  });

  it("the Discord digest's month figure equals the calendar's for the same creator and month", async () => {
    const young = campaign({ createdAt: new Date("2026-07-10T00:00:00.000Z") });
    prismaMock.campaign.findMany.mockResolvedValue([young]);
    const digest = await projectCreatorIncome(CID, NOW);
    // The calendar sends the viewer's LOCAL month bounds (here UTC-7), which
    // differ from the digest's UTC month: a flat 30 days makes both agree.
    const calendar = await buildProjection({
      userId: CID,
      campaigns: [young] as never,
      granularity: "month",
      projStart: new Date("2026-07-01T07:00:00.000Z"),
      projEnd: new Date("2026-08-01T06:59:59.999Z"),
      currentByCampaign: new Map(),
      now: NOW,
    });
    expect(digest?.monthly).toBe(900);
    expect(calendar.totals.projected).toBe(digest?.monthly);
  });

  it("a month drops master templates; a week keeps today's scope", async () => {
    const rows = [
      campaign(),
      campaign({ id: "master", name: "Template", isMaster: true, dailyVideos: 51 }),
    ] as never;
    const month = await buildProjection({
      userId: CID,
      campaigns: rows,
      granularity: "month",
      ...JUNE,
      currentByCampaign: new Map(),
      now: NOW,
    });
    expect(month.totals.projected).toBe(900);
    expect(month.byCampaign.map((l) => l.campaignId)).toEqual(["camp1"]);
    const week = await buildProjection({
      userId: CID,
      campaigns: rows,
      granularity: "week",
      projStart: new Date("2026-07-06T00:00:00.000Z"),
      projEnd: new Date("2026-07-12T23:59:59.999Z"),
      currentByCampaign: new Map(),
      now: NOW,
    });
    expect(week.byCampaign).toHaveLength(2);
  });

  it("a deal created after the month ended is out of scope for it", async () => {
    const p = await run(null, {
      projStart: new Date("2025-12-01T00:00:00.000Z"),
      projEnd: new Date("2025-12-31T23:59:59.999Z"),
    });
    expect(p.totals.projected).toBe(0);
  });

  it("week, year and custom windows keep the day count", async () => {
    // A week from Jul 6: 7 days x 3 x $10 = $210.
    const week = await runLive("week", new Date("2026-07-06T00:00:00.000Z"), new Date("2026-07-12T23:59:59.999Z"));
    expect(week.totals.projected).toBe(210);
    // A custom range that is one calendar month still counts its 31 days.
    const custom = await runLive("custom", new Date("2026-07-01T00:00:00.000Z"), new Date("2026-07-31T23:59:59.999Z"));
    expect(custom.totals.projected).toBe(930);
    // A deal created Jul 10 counts Jul 10..Dec 31 = 175 days of the year.
    const year = await runLive("year", new Date("2026-01-01T00:00:00.000Z"), new Date("2026-12-31T23:59:59.999Z"), { createdAt: new Date("2026-07-10T00:00:00.000Z") });
    expect(year.totals.projected).toBe(5250);
  });

  it("lifetime ('all') still skips archived deals", async () => {
    const p = await buildProjection({
      userId: CID,
      campaigns: [campaign({ archivedAt: new Date("2026-07-10T00:00:00.000Z") })] as never,
      granularity: "all",
      projStart: null,
      projEnd: null,
      currentByCampaign: new Map(),
      now: NOW,
    });
    expect(p.totals.projected).toBe(0);
  });
});
