/**
 * STRESS + correctness tests for the CAMPAIGNS lane (visuals 9–12) —
 * `lib/community/dashboard/campaigns.ts`.
 *
 * Visuals:
 *  - (9)  performance       — views/videos/earnings by campaign NAME, views desc.
 *  - (10) creatorsPerCampaign — distinct creators per campaign.
 *  - (11) brands            — same attribution rolled up to the brand name.
 *  - (12) leaderboard       — campaigns ranked by views (1-based), earnings
 *                             exposed for client re-sort.
 *
 * The leader places creators into NAMED campaigns; attribution = a member's
 * PUBLISHED `ScheduledPost` (campaignId not null) whose published `PostTarget`
 * links a `PlatformPost`. Grouping is by campaign NAME across ALL members
 * (community is a layer above brands — never a single campaignId; BUG A guard).
 *
 * STRESS focus: thousands of attributed posts across hundreds of campaigns rank
 * correctly, the leaderboard rank is a dense 1..N with views strictly
 * non-increasing, distinct-creator counts are exact, and cross-platform
 * UnifiedVideos pay/count once even at volume.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { aggregateCampaigns } from "@/lib/community/dashboard/campaigns";

interface TargetStub {
  viewCount?: number | null;
  paymentPerVideoSnapshot?: number | null;
  basePayMinViewsSnapshot?: number | null;
  viewBonusesSnapshot?: unknown;
  viewBonusModeSnapshot?: string | null;
  unifiedVideoId?: string | null;
  /** When false, the target has no linked PlatformPost (unpublished/missing). */
  hasPost?: boolean;
}

function target(s: TargetStub) {
  if (s.hasPost === false) return { platformPost: null };
  return {
    platformPost: {
      viewCount: s.viewCount ?? null,
      paymentPerVideoSnapshot: s.paymentPerVideoSnapshot ?? null,
      basePayMinViewsSnapshot: s.basePayMinViewsSnapshot ?? null,
      viewBonusesSnapshot: s.viewBonusesSnapshot ?? null,
      viewBonusModeSnapshot: s.viewBonusModeSnapshot ?? "REPLACE",
      unifiedVideoLink: s.unifiedVideoId
        ? { unifiedVideoId: s.unifiedVideoId }
        : null,
    },
  };
}

interface PostStub {
  userId: string;
  campaignName: string | null;
  brandId?: string | null;
  brandName?: string | null;
  targets: TargetStub[];
}

function schedPost(s: PostStub) {
  return {
    userId: s.userId,
    campaign: s.campaignName
      ? {
          name: s.campaignName,
          brandId: s.brandId ?? null,
          brand: s.brandId
            ? { brandName: s.brandName ?? null, name: null }
            : null,
        }
      : null,
    targets: s.targets.map(target),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
});

// ─────────────────────────────── empty / guards ───────────────────────────

describe("aggregateCampaigns · empty + BUG A guard", () => {
  it("no members → empty bundle, no DB read", async () => {
    const out = await aggregateCampaigns([]);
    expect(out).toEqual({
      performance: [],
      creatorsPerCampaign: [],
      brands: [],
      leaderboard: [],
    });
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("queries by member userId across ALL campaigns (never pins a campaignId)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    await aggregateCampaigns(["a", "b"]);
    const where = mockPrisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["a", "b"]);
    expect(where.status).toBe("PUBLISHED");
    // "any attributed campaign" is allowed; a concrete campaignId string is not.
    expect(typeof where.campaignId).not.toBe("string");
  });

  it("skips posts with no campaign name and targets with no linked PlatformPost", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      schedPost({ userId: "a", campaignName: null, targets: [{ viewCount: 999 }] }),
      schedPost({
        userId: "a",
        campaignName: "Live",
        targets: [{ hasPost: false }, { viewCount: 100, paymentPerVideoSnapshot: 5 }],
      }),
    ]);
    const out = await aggregateCampaigns(["a"]);
    expect(out.performance).toHaveLength(1);
    expect(out.performance[0].campaign).toBe("Live");
    expect(out.performance[0].views).toBe(100); // null-post target ignored
    expect(out.performance[0].videos).toBe(1);
  });
});

// ────────────────────────────── correctness ───────────────────────────────

describe("aggregateCampaigns · correctness (9–12)", () => {
  it("groups by campaign NAME across members and counts distinct creators", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      // "Summer Drop": creator-a (2 posts) + creator-b (1 post)
      schedPost({
        userId: "a",
        campaignName: "Summer Drop",
        brandId: "brand-x",
        brandName: "BrandX",
        targets: [{ viewCount: 1000, paymentPerVideoSnapshot: 50 }],
      }),
      schedPost({
        userId: "a",
        campaignName: "Summer Drop",
        brandId: "brand-x",
        brandName: "BrandX",
        targets: [{ viewCount: 500, paymentPerVideoSnapshot: 50 }],
      }),
      schedPost({
        userId: "b",
        campaignName: "Summer Drop",
        brandId: "brand-x",
        brandName: "BrandX",
        targets: [{ viewCount: 2000, paymentPerVideoSnapshot: 50 }],
      }),
      // "Holiday Push": creator-a only
      schedPost({
        userId: "a",
        campaignName: "Holiday Push",
        targets: [{ viewCount: 100, paymentPerVideoSnapshot: 50 }],
      }),
    ]);
    const out = await aggregateCampaigns(["a", "b"]);

    const summer = out.performance.find((r) => r.campaign === "Summer Drop")!;
    expect(summer.views).toBe(3500);
    expect(summer.videos).toBe(3);
    expect(summer.earnings).toBe(150); // 3 standalone videos × $50
    expect(summer.creatorCount).toBe(2); // a + b distinct

    const holiday = out.performance.find((r) => r.campaign === "Holiday Push")!;
    expect(holiday.creatorCount).toBe(1);

    // Performance sorted by views desc.
    expect(out.performance[0].campaign).toBe("Summer Drop");

    // creatorsPerCampaign mirrors the distinct counts.
    const cpc = Object.fromEntries(
      out.creatorsPerCampaign.map((r) => [r.campaign, r.creatorCount]),
    );
    expect(cpc["Summer Drop"]).toBe(2);
    expect(cpc["Holiday Push"]).toBe(1);

    // Brand breakdown rolls BrandX up across its attributed posts.
    const brandX = out.brands.find((r) => r.brand === "BrandX")!;
    expect(brandX.views).toBe(3500);
    expect(brandX.creatorCount).toBe(2);
  });

  it("ranks the leaderboard by views (1-based, dense) and exposes earnings", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      schedPost({ userId: "a", campaignName: "Low", targets: [{ viewCount: 100, paymentPerVideoSnapshot: 5 }] }),
      schedPost({ userId: "a", campaignName: "High", targets: [{ viewCount: 9000, paymentPerVideoSnapshot: 5 }] }),
      schedPost({ userId: "a", campaignName: "Mid", targets: [{ viewCount: 3000, paymentPerVideoSnapshot: 5 }] }),
    ]);
    const out = await aggregateCampaigns(["a"]);
    expect(out.leaderboard.map((e) => [e.rank, e.campaign])).toEqual([
      [1, "High"],
      [2, "Mid"],
      [3, "Low"],
    ]);
    // Views strictly non-increasing across ranks.
    for (let i = 1; i < out.leaderboard.length; i++) {
      expect(out.leaderboard[i - 1].views).toBeGreaterThanOrEqual(out.leaderboard[i].views);
    }
    // Earnings exposed for client re-sort.
    expect(out.leaderboard[0]).toHaveProperty("earnings");
  });

  it("pays a cross-platform UnifiedVideo ONCE per campaign (max-views wins)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      schedPost({
        userId: "a",
        campaignName: "Unified",
        targets: [
          { viewCount: 1000, paymentPerVideoSnapshot: 80, unifiedVideoId: "uv-1" },
          { viewCount: 4000, paymentPerVideoSnapshot: 80, unifiedVideoId: "uv-1" },
        ],
      }),
    ]);
    const out = await aggregateCampaigns(["a"]);
    const row = out.performance[0];
    // Reach (views) stacks both targets.
    expect(row.views).toBe(5000);
    // De-duped video count = 1; paid once.
    expect(row.videos).toBe(1);
    expect(row.earnings).toBe(80);
  });
});

// ─────────────────────────────── STRESS ───────────────────────────────────

describe("aggregateCampaigns · STRESS (300 campaigns, 6,000 attributed posts)", () => {
  it("ranks correctly, dense 1..N, distinct-creator counts exact, fast", async () => {
    const CAMPAIGNS = 300;
    const POSTS = 6000;
    const memberIds = Array.from({ length: 200 }, (_, i) => `m-${i}`);

    // Expected per-campaign aggregates we compute alongside the fixtures.
    const expectedViews = new Map<string, number>();
    const expectedCreators = new Map<string, Set<string>>();

    const posts = [];
    for (let i = 0; i < POSTS; i++) {
      const campaign = `Campaign ${i % CAMPAIGNS}`;
      const userId = `m-${i % 200}`;
      const views = (i % 1000) + 1;
      posts.push(
        schedPost({
          userId,
          campaignName: campaign,
          brandId: `brand-${i % 25}`,
          brandName: `Brand ${i % 25}`,
          targets: [{ viewCount: views, paymentPerVideoSnapshot: 3 }],
        }),
      );
      expectedViews.set(campaign, (expectedViews.get(campaign) ?? 0) + views);
      const set = expectedCreators.get(campaign) ?? new Set<string>();
      set.add(userId);
      expectedCreators.set(campaign, set);
    }
    mockPrisma.scheduledPost.findMany.mockResolvedValue(posts);

    const t0 = performance.now();
    const out = await aggregateCampaigns(memberIds);
    const ms = performance.now() - t0;

    // One row per distinct campaign name.
    expect(out.performance).toHaveLength(CAMPAIGNS);
    expect(out.leaderboard).toHaveLength(CAMPAIGNS);

    // Leaderboard ranks are a DENSE 1..N with views strictly non-increasing.
    expect(out.leaderboard.map((e) => e.rank)).toEqual(
      Array.from({ length: CAMPAIGNS }, (_, i) => i + 1),
    );
    for (let i = 1; i < out.leaderboard.length; i++) {
      expect(out.leaderboard[i - 1].views).toBeGreaterThanOrEqual(out.leaderboard[i].views);
    }

    // Every campaign's views + distinct creators reconcile exactly.
    for (const row of out.performance) {
      expect(row.views).toBe(expectedViews.get(row.campaign));
      expect(row.creatorCount).toBe(expectedCreators.get(row.campaign)!.size);
      expect(Number.isFinite(row.earnings)).toBe(true);
    }

    // creatorsPerCampaign is the same universe, sorted by creators desc.
    expect(out.creatorsPerCampaign).toHaveLength(CAMPAIGNS);
    for (let i = 1; i < out.creatorsPerCampaign.length; i++) {
      expect(out.creatorsPerCampaign[i - 1].creatorCount).toBeGreaterThanOrEqual(
        out.creatorsPerCampaign[i].creatorCount,
      );
    }

    // Brand breakdown is bounded by the distinct brand count, views desc.
    expect(out.brands.length).toBeLessThanOrEqual(25);
    for (let i = 1; i < out.brands.length; i++) {
      expect(out.brands[i - 1].views).toBeGreaterThanOrEqual(out.brands[i].views);
    }

    expect(ms).toBeLessThan(2000);
  });

  it("de-dups thousands of cross-platform UnifiedVideos in one campaign", async () => {
    // 3,000 unified videos, each on 3 targets in the SAME campaign = 9,000
    // targets. Video count = 3,000; earnings = 3,000 × $2 (paid once each).
    const VIDEOS = 3000;
    const targets: TargetStub[] = [];
    for (let v = 0; v < VIDEOS; v++) {
      for (let p = 0; p < 3; p++) {
        targets.push({
          viewCount: 100 * (p + 1) + v,
          paymentPerVideoSnapshot: 2,
          unifiedVideoId: `uv-${v}`,
        });
      }
    }
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      schedPost({ userId: "a", campaignName: "Mega", targets }),
    ]);

    const t0 = performance.now();
    const out = await aggregateCampaigns(["a"]);
    const ms = performance.now() - t0;

    expect(out.performance).toHaveLength(1);
    expect(out.performance[0].videos).toBe(VIDEOS); // de-duped count
    expect(out.performance[0].earnings).toBe(VIDEOS * 2); // paid once each
    expect(ms).toBeLessThan(2000);
  });
});
