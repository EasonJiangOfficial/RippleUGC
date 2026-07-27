/**
 * Regression guard for FIX A (fix round, 2026-07): `buildOrgDashboard` must
 * skip the per-campaign `aggregateCampaigns` Prisma aggregation ENTIRELY for
 * COMMUNITY orgs. Before this fix it ran unconditionally on every
 * `/api/community/dashboard` load, computing a real `campaigns` payload that
 * `app/community/dashboard/page.tsx` passed to `DashboardCharts` only for the
 * component to discard it — the Campaigns band renders exclusively for
 * `variant === "brand"` (see `DashboardCharts.tsx`, owner 2026-07-17: "there
 * are multiple campaigns that a creator in the community is linked to. Not
 * just one campaign").
 *
 * BRAND must keep calling it unchanged — `campaigns.brandCampaign` (the
 * single-campaign per-creator rollup) is built FROM its result.
 *
 * Isolates `buildOrgDashboard`'s scope-branching logic from the real
 * aggregation modules — each already has its own dedicated suite (e.g.
 * `lib/community/dashboard/__tests__/campaigns.test.ts` for the aggregation's
 * OWN computation, and the community/brand dashboard route tests for the
 * full-stack payload shape) — by stubbing every aggregation dependency to a
 * minimal valid shape and spying ONLY on `aggregateCampaigns`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { HeroKpis, TrendsData } from "@/lib/community/dashboard-types";

const mockAggregateCampaigns = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/dashboard/campaigns", () => ({
  aggregateCampaigns: mockAggregateCampaigns,
}));

vi.mock("@/app/api/community/dashboard/aggregate", () => ({
  getCommunityMemberIds: vi.fn().mockResolvedValue(["creator-a"]),
  aggregateMembers: vi.fn().mockResolvedValue([
    {
      creatorId: "creator-a",
      name: "Alice",
      image: null,
      totalViews: 100,
      videoCount: 1,
      brandCount: 1,
      brands: ["BrandX"],
      campaigns: ["Summer"],
      campaignCount: 1,
    },
  ]),
  aggregateMemberEarnings: vi
    .fn()
    .mockResolvedValue(new Map([["creator-a", 0]])),
  aggregateTimeSeries: vi.fn().mockResolvedValue([]),
  rankLeaderboard: vi.fn().mockReturnValue([]),
}));

const emptyDelta = vi.hoisted(() => ({
  current: 0,
  previous: 0,
  deltaPct: null,
  direction: "flat" as const,
}));

vi.mock("@/lib/community/dashboard/trends", () => ({
  aggregateTrends: vi.fn().mockResolvedValue({
    window: "30d",
    viewsByPlatform: [],
    cadence: [],
    earnings: [],
    engagementRate: [],
    newMembers: [],
  } satisfies TrendsData),
  aggregateHeroKpis: vi.fn().mockResolvedValue({
    totalMembers: 1,
    totalVideos: 1,
    totalViews: 100,
    totalEarnings: 0,
    deltas: {
      members: emptyDelta,
      videos: emptyDelta,
      views: emptyDelta,
      earnings: emptyDelta,
    },
  } satisfies HeroKpis),
}));

vi.mock("@/lib/community/dashboard/creators-health", () => ({
  aggregateCreatorsHealth: vi.fn().mockResolvedValue({
    activity: { activeWindowDays: 30, active: 0, dormant: 0, total: 0 },
    engagement: [],
    momentum: [],
    avgViews: [],
  }),
}));

const mockAggregateContent = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    topVideos: [],
    platformViews: [],
    viewDistribution: [],
    platformVideos: [],
    totalVideosDeduped: 0,
  }),
);
vi.mock("@/lib/community/dashboard/content", () => ({
  aggregateContent: mockAggregateContent,
  // Mirrors the real constant — buildOrgDashboard bakes exactly one card page.
  TOP_VIDEOS_DEFAULT_LIMIT: 5,
}));

vi.mock("@/lib/community/dashboard/leaderboard-accounts", () => ({
  attachLeaderboardAccounts: vi.fn().mockResolvedValue([]),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  campaign: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { buildOrgDashboard } from "@/lib/dashboard/org-dashboard";

beforeEach(() => {
  vi.clearAllMocks();
  mockAggregateCampaigns.mockResolvedValue({
    performance: [],
    creatorsPerCampaign: [],
    brands: [],
    leaderboard: [],
  });
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findFirst.mockResolvedValue(null);
});

describe("buildOrgDashboard · campaigns-aggregation skip (FIX A)", () => {
  it("COMMUNITY (default scope): never calls aggregateCampaigns, and the payload OMITS campaigns", async () => {
    const payload = await buildOrgDashboard("org-1", "Test Org", "30d");

    expect(mockAggregateCampaigns).not.toHaveBeenCalled();
    expect(payload.campaigns).toBeUndefined();
  });

  it("BRAND scope: STILL calls aggregateCampaigns exactly once, scoped to the brand id, and the payload carries campaigns.brandCampaign", async () => {
    const payload = await buildOrgDashboard("org-1", "Test Org", "30d", {
      scope: "brand",
    });

    expect(mockAggregateCampaigns).toHaveBeenCalledTimes(1);
    expect(mockAggregateCampaigns).toHaveBeenCalledWith(
      ["creator-a"],
      "org-1",
    );
    expect(payload.campaigns).toBeDefined();
    expect(payload.campaigns?.brandCampaign).toBeDefined();
  });
});

describe("buildOrgDashboard · Top-Videos bake size parity (owner: 'Why is the load limit different?')", () => {
  it("bakes exactly ONE card page (TOP_VIDEOS_DEFAULT_LIMIT = 5) into content.topVideos for BOTH scopes — never the legacy 12-row grid", async () => {
    await buildOrgDashboard("org-1", "Test Org", "30d");
    await buildOrgDashboard("org-1", "Test Org", "30d", { scope: "brand" });

    expect(mockAggregateContent).toHaveBeenCalledTimes(2);
    for (const call of mockAggregateContent.mock.calls) {
      // aggregateContent(memberIds, members, topN, scopeBrandId)
      expect(call[2]).toBe(5);
    }
  });
});
