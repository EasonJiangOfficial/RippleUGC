/**
 * checkBudgetCapAlerts — the DB-touching orchestrator. Mocks prisma to prove
 * the wiring (evaluate -> existing-rows read -> planWrites -> write plan)
 * without a real database, and that it never throws.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaignTrendAlert: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { checkBudgetCapAlerts, type BudgetCapCampaignConfig } from "@/lib/alerts/budget-cap/check";

const NOW = new Date("2026-07-15T12:00:00.000Z");

function campaign(over: Partial<BudgetCapCampaignConfig> = {}): BudgetCapCampaignConfig {
  return {
    id: "campaign-1",
    name: "Summer Launch",
    brandId: "brand-1",
    archivedAt: null,
    budgetCap: 100,
    paymentPerVideo: 20,
    basePayMinViews: 0,
    viewBonuses: [],
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: [],
    cpmMode: "ADD",
    cpmMinViews: null,
    ...over,
  };
}

const VIDEO_THIS_MONTH = {
  postedAt: new Date("2026-07-10T00:00:00.000Z"),
  posts: [{ platform: "TIKTOK", viewCount: 1000 }],
};
const VIDEO_LAST_MONTH = {
  postedAt: new Date("2026-06-10T00:00:00.000Z"),
  posts: [{ platform: "TIKTOK", viewCount: 1000 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.campaignTrendAlert.findMany.mockResolvedValue([]);
  mocks.prisma.campaignTrendAlert.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.campaignTrendAlert.create.mockResolvedValue({});
});

describe("checkBudgetCapAlerts", () => {
  it("no-ops (no DB reads) when the campaign has no brandId — budget cap is brand-only", async () => {
    await checkBudgetCapAlerts(campaign({ brandId: null }), [VIDEO_THIS_MONTH], NOW);
    expect(mocks.prisma.campaignTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("no-ops when no budgetCap is set", async () => {
    await checkBudgetCapAlerts(campaign({ budgetCap: null }), [VIDEO_THIS_MONTH], NOW);
    expect(mocks.prisma.campaignTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("ignores videos posted in a PRIOR cycle when computing this month's spend", async () => {
    // Only 20 (one video, base pay $20/video) against a $100 cap posted THIS
    // month qualifies; a $20 video from last month must not count, so pay
    // stays under 80% and nothing fires.
    await checkBudgetCapAlerts(campaign({ budgetCap: 100 }), [VIDEO_LAST_MONTH], NOW);
    expect(mocks.prisma.campaignTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("reads existing rows, plans, and PERSISTS when a threshold is crossed", async () => {
    // 5 videos this month * $20 base pay = $100 spend against a $100 cap -> 100%.
    const videos = Array.from({ length: 5 }, () => VIDEO_THIS_MONTH);
    await checkBudgetCapAlerts(campaign({ budgetCap: 100 }), videos, NOW);

    expect(mocks.prisma.campaignTrendAlert.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          campaignId: "campaign-1",
          alertType: { in: ["BUDGET_CAP_80", "BUDGET_CAP_100"] },
          period: "2026-07",
        }),
      }),
    );
    // Both thresholds crossed at 100% -> 2 new rows created (no existing rows).
    expect(mocks.prisma.campaignTrendAlert.create).toHaveBeenCalledTimes(2);
  });

  it("does NOT write when under 80% — no candidates, no DB write calls", async () => {
    await checkBudgetCapAlerts(campaign({ budgetCap: 10_000 }), [VIDEO_THIS_MONTH], NOW);
    expect(mocks.prisma.campaignTrendAlert.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.campaignTrendAlert.create).not.toHaveBeenCalled();
  });

  it("never throws even when the DB read fails (fail-soft, mirrors recordAlert)", async () => {
    mocks.prisma.campaignTrendAlert.findMany.mockRejectedValue(new Error("db down"));
    const videos = Array.from({ length: 5 }, () => VIDEO_THIS_MONTH);
    await expect(
      checkBudgetCapAlerts(campaign({ budgetCap: 100 }), videos, NOW),
    ).resolves.toBeUndefined();
  });
});
