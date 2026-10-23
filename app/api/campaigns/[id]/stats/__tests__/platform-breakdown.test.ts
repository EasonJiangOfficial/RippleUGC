/**
 * GET /api/campaigns/[id]/stats — per-platform split of the time-series
 * (2026-10-22). The deal performance card filters and stacks engagement by
 * platform from `timeseries[].byPlatform`, so the split must sum to the day
 * totals and come from the same single SQL bucket query.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn() },
    platformPost: { aggregate: vi.fn(), count: vi.fn() },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/campaigns/[id]/stats/route";

function dayKey(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

const row = (day: string, platform: string, views: number) => ({
  day,
  platform,
  views: BigInt(views),
  likes: BigInt(views / 10),
  comments: BigInt(0),
  shares: BigInt(0),
  saved: BigInt(0),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: "user-1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    userId: "user-1",
    brandId: null,
    masterCampaignId: null,
  });
  mocks.prisma.platformPost.aggregate.mockResolvedValue({ _sum: {} });
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
});

async function get(range = "7") {
  const res = await GET(
    new NextRequest(`http://localhost/api/campaigns/camp-1/stats?range=${range}`),
    { params: Promise.resolve({ id: "camp-1" }) },
  );
  return res.json();
}

describe("GET /api/campaigns/[id]/stats — platform breakdown", () => {
  it("groups the bucket query by day AND the account's platform", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    await get();
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = (mocks.prisma.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
    expect(sql).toContain('ca."platform"');
    expect(sql).toMatch(/GROUP BY 1, 2/);
  });

  it("splits each day by platform, and the split sums to the day total", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([
      row(dayKey(0), "INSTAGRAM", 100),
      row(dayKey(0), "TIKTOK", 50),
      row(dayKey(3), "TIKTOK", 20),
    ]);
    const body = await get();
    const today = body.timeseries.find((p: { date: string }) => p.date === dayKey(0));
    expect(today.views).toBe(150);
    expect(today.likes).toBe(15);
    expect(today.byPlatform).toEqual({
      INSTAGRAM: { views: 100, likes: 10, comments: 0, shares: 0, saved: 0 },
      TIKTOK: { views: 50, likes: 5, comments: 0, shares: 0, saved: 0 },
    });
    const d3 = body.timeseries.find((p: { date: string }) => p.date === dayKey(3));
    expect(d3.byPlatform).toEqual({ TIKTOK: { views: 20, likes: 2, comments: 0, shares: 0, saved: 0 } });

    for (const p of body.timeseries as Array<{ views: number; byPlatform: Record<string, { views: number }> }>) {
      const split = Object.values(p.byPlatform).reduce((a, m) => a + m.views, 0);
      expect(split).toBe(p.views);
    }
  });

  it("days with no posts carry an empty split, not a missing one", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    const body = await get();
    expect(body.timeseries).toHaveLength(7);
    for (const p of body.timeseries) expect(p.byPlatform).toEqual({});
  });
});
