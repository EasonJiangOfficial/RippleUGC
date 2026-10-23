/**
 * The digest's projected-income number, end to end (the REAL
 * `projectCreatorIncome` — only prisma and the unrelated digest helpers are
 * mocked), for the two things it must get right:
 *
 *  1. A BRAND digest prints only THAT brand's income. Brand A's Discord channel
 *     must never show Brand B's rates. The COMMUNITY digest stays global — the
 *     community/brand split is deliberate (it mirrors the views path in
 *     `getVideosDueTodayByBrand`), so both directions are pinned here.
 *  2. The override hop resolves through `masterCampaignId`, so the digest number
 *     equals the finances-page number when a master is renamed away from its
 *     replica.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const { prismaMock, viewStatsMock } = vi.hoisted(() => ({
  prismaMock: {
    creatorViewSnapshot: { findMany: vi.fn().mockResolvedValue([]) },
    campaign: { findMany: vi.fn() },
    scheduledPost: { count: vi.fn().mockResolvedValue(0) },
    creatorTrendAlert: { findMany: vi.fn().mockResolvedValue([]) },
    creatorPaymentOverride: { findMany: vi.fn().mockResolvedValue([]) },
  },
  viewStatsMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/brand-view-stats", () => ({ aggregateMemberViewStats: viewStatsMock }));
vi.mock("@/lib/community/creator-todos", () => ({ getCreatorTodosForLeader: vi.fn(async () => []) }));
vi.mock("@/lib/community/self-todos", () => ({ getSelfTodosForCreator: vi.fn(async () => []) }));
vi.mock("@/lib/community/weekly-goals", () => ({ getWeeklyGoalsForCreator: vi.fn(async () => []) }));
vi.mock("@/lib/community/roadmap", () => ({ getMemberRoadmapProgressForLeader: vi.fn(async () => null) }));
vi.mock("@/lib/org/todos-weekly-goals-guard", () => ({
  isTodosAndWeeklyGoalsEnabledForOrg: vi.fn(async () => true),
}));
vi.mock("@/lib/posts/ensure-daily-rows", () => ({
  ensureDailyRows: vi.fn().mockResolvedValue({ created: 0 }),
  localDayWindowUtc: vi.fn(() => ({
    startUtc: new Date("2026-07-15T00:00:00.000Z"),
    endUtc: new Date("2026-07-16T00:00:00.000Z"),
  })),
}));

import { buildCreatorDigest } from "@/lib/community/discord-digest";

const CID = "creator1";
const BRAND_A = "brandA";
const BRAND_B = "brandB";
// Mid-July: a month is a flat 30 days (owner, 2026-10-21), so 1 video/day at
// $10 = $300 for the month, even though July has 31 days.
const NOW = new Date("2026-07-15T08:00:00.000Z");

function campaign(over: Record<string, unknown> = {}) {
  return {
    id: "campA",
    name: "Summer",
    brandId: BRAND_A,
    masterCampaignId: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    dailyVideos: 1,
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

/** prisma.campaign.findMany serves two callers; only the projection one
 *  selects paymentPerVideo. Honour the brandId filter AND the `select` like the
 *  DB would — a column the query never asked for must not reach the caller. */
function setCampaigns(rows: ReturnType<typeof campaign>[]) {
  prismaMock.campaign.findMany.mockImplementation(async (args: any) => {
    if (!args?.select?.paymentPerVideo) return []; // videos-due-today path
    const brandId = args.where?.brandId;
    const kept = brandId ? rows.filter((r) => r.brandId === brandId) : rows;
    const cols = Object.keys(args.select).filter((k) => args.select[k]);
    return kept.map((r) =>
      Object.fromEntries(cols.map((k) => [k, (r as any)[k]])),
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.creatorViewSnapshot.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.creatorTrendAlert.findMany.mockResolvedValue([]);
  prismaMock.creatorPaymentOverride.findMany.mockResolvedValue([]);
  viewStatsMock.mockResolvedValue({
    byCreator: new Map([[CID, { totalViews: 0, videosPosted: 0 }]]),
    totalViews: 0,
    totalVideos: 0,
  });
});

const TWO_BRANDS = [
  campaign(),
  campaign({
    id: "campB",
    name: "Brand B deal",
    brandId: BRAND_B,
    paymentPerVideo: new Prisma.Decimal(100),
  }),
];

describe("digest projected income scope", () => {
  it("a BRAND digest projects only that brand's deals ($300, not $3,300)", async () => {
    setCampaigns(TWO_BRANDS);
    const d = await buildCreatorDigest({
      brandId: BRAND_A,
      creatorId: CID,
      now: NOW,
      scopeBrandId: BRAND_A,
    });
    expect(d.income).toEqual({ monthly: 300, daily: 10 });
    // ... and it asked the DB for one brand, rather than filtering after.
    const projCall = prismaMock.campaign.findMany.mock.calls.find(
      (c: any[]) => c[0]?.select?.paymentPerVideo,
    );
    expect(projCall![0].where).toEqual({
      userId: CID,
      archivedAt: null,
      brandId: BRAND_A,
    });
  });

  it("a COMMUNITY digest stays global (unscoped), exactly like its views path", async () => {
    setCampaigns(TWO_BRANDS);
    const d = await buildCreatorDigest({ brandId: BRAND_A, creatorId: CID, now: NOW });
    expect(d.income).toEqual({ monthly: 3300, daily: 110 });
    const projCall = prismaMock.campaign.findMany.mock.calls.find(
      (c: any[]) => c[0]?.select?.paymentPerVideo,
    );
    expect(projCall![0].where).toEqual({ userId: CID, archivedAt: null });
  });

  it("resolves the override through masterCampaignId when the master was renamed", async () => {
    // Replica still named "Summer" at $25/post; its MASTER was renamed to
    // "Fall 2026" and carries a $40/post override. A second brand override
    // exists, so the single-override brand fallback cannot rescue the hop.
    setCampaigns([
      campaign({
        id: "replica1",
        name: "Summer",
        masterCampaignId: "master1",
        paymentPerVideo: new Prisma.Decimal(25),
      }),
    ]);
    prismaMock.creatorPaymentOverride.findMany.mockResolvedValue([
      {
        campaignId: "master1",
        paymentPerVideo: new Prisma.Decimal(40),
        basePayMinViews: null,
        viewBonuses: null,
        viewBonusMode: null,
        cpmRate: null,
        cpmViewUnit: null,
        cpmCapViews: null,
        cpmTiers: null,
        cpmMode: null,
        cpmMinViews: null,
        tierEvaluationMode: null,
        campaign: { id: "master1", brandId: BRAND_A, name: "Fall 2026" },
      },
      {
        campaignId: "master2",
        paymentPerVideo: new Prisma.Decimal(5),
        basePayMinViews: null,
        viewBonuses: null,
        viewBonusMode: null,
        cpmRate: null,
        cpmViewUnit: null,
        cpmCapViews: null,
        cpmTiers: null,
        cpmMode: null,
        cpmMinViews: null,
        tierEvaluationMode: null,
        campaign: { id: "master2", brandId: BRAND_A, name: "Winter" },
      },
    ]);
    const d = await buildCreatorDigest({
      brandId: BRAND_A,
      creatorId: CID,
      now: NOW,
      scopeBrandId: BRAND_A,
    });
    // The finances page reads $40/post: 1 video x $40 today, x 30 days.
    expect(d.income).toEqual({ monthly: 1200, daily: 40 });
  });
});
