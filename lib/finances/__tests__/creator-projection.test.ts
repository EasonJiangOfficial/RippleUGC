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
  it("month = dailyVideos x rate x days in the month; day = its OWN window, not month/30", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([campaign()]);
    const p = await projectCreatorIncome(CID, NOW);
    // July has 31 days: 3 videos x $10 x 31 = $930. Today: 3 x $10 = $30.
    expect(p).toEqual({ monthly: 930, daily: 30 });
    // 930 / 31 happens to be 30 here, so prove the day window is real by
    // making the campaign younger than the month.
    prismaMock.campaign.findMany.mockResolvedValue([
      campaign({ createdAt: new Date("2026-07-10T00:00:00.000Z") }),
    ]);
    const young = await projectCreatorIncome(CID, NOW);
    // Only Jul 10..31 = 22 days exist: 3 x $10 x 22 = $660, but today is still $30.
    expect(young).toEqual({ monthly: 660, daily: 30 });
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
    expect(await projectCreatorIncome(CID, NOW)).toEqual({ monthly: 930, daily: 30 });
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

  it("counts a deal archived since then, up to its archive instant", async () => {
    // Archived Jun 10 00:00 UTC: Jun 1..Jun 9 = 9 days x 3 x $10 = $270.
    const p = await run(new Date("2026-06-10T00:00:00.000Z"));
    expect(p.totals.projected).toBe(270);
    expect(p.buckets.reduce((s, b) => s + b.projected, 0)).toBe(270);
  });

  it("still skips a deal archived before the window opened", async () => {
    const p = await run(new Date("2026-05-20T00:00:00.000Z"));
    expect(p.totals.projected).toBe(0);
  });

  // Review F6 (2026-10-20): the open current month dropped a deal archived
  // mid-month while its earnings still counted, so earned > projected on the
  // calendar's default view.
  it("an open window (this month) counts a deal archived inside it, up to its archive instant", async () => {
    const p = await run(new Date("2026-07-10T00:00:00.000Z"), {
      projStart: new Date("2026-07-01T00:00:00.000Z"),
      projEnd: new Date("2026-07-31T23:59:59.999Z"),
    });
    // Jul 1..Jul 9 = 9 days x 3 x $10.
    expect(p.totals.projected).toBe(270);
  });

  // Review F6 (2026-10-20, round 3): the campaign page's outlook
  // (CampaignIncomeOutlook, projGranularity=month) reads the deal's OWN
  // byCampaign line. A deal archived this month now gets a prorated line
  // there, matching /finances, where before it had none.
  it("the campaign-page outlook's line for a deal archived this month is prorated to its archive", async () => {
    const p = await run(new Date("2026-07-10T00:00:00.000Z"), {
      projStart: new Date("2026-07-01T00:00:00.000Z"),
      projEnd: new Date("2026-07-31T23:59:59.999Z"),
    });
    const line = p.byCampaign.find((l) => l.campaignId === "camp1");
    expect(line?.projected).toBe(270);
    expect(line?.maxPosts).toBe(27);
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
