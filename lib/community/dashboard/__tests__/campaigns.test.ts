/**
 * Edge-case unit tests for the CAMPAIGN aggregations (visuals 9–12) in
 * `lib/community/dashboard/campaigns.ts`.
 *
 * The leader places creators into NAMED campaigns; attribution flows from
 * `ScheduledPost` (PUBLISHED, campaignId set) → published `PostTarget` →
 * `PlatformPost`. Invariants pinned:
 *  - Grouping is by campaign NAME across members (community is a layer above
 *    brands — never a single campaignId), so the same name from two members'
 *    campaign copies rolls into ONE row.
 *  - Views are RAW reach (every platform target counts); earnings + the de-duped
 *    video count pay/count ONCE per UnifiedVideo (max-views row wins).
 *  - Earnings use the campaign's CURRENT pay rate (NOT a per-post snapshot),
 *    override-first when a linked PlatformPost carries a manualEarningsOverride.
 *  - null viewCounts coalesce to 0 (no NaN); the leaderboard ranks by views desc.
 *  - Money is read-only leader METRICS.
 *
 * Edge cases: empty community, members with zero attributed posts, all-null
 * viewCounts, a single member, a member with no campaigns (no attribution),
 * posts with no linked PlatformPost, a creator on multiple platforms (dedup).
 *
 * Only `prisma` is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { aggregateCampaigns } from "@/lib/community/dashboard/campaigns";

interface TargetStub {
  viewCount?: number | null;
  /** Manual per-video override on the linked PlatformPost (override-first). */
  override?: number | null;
  unifiedVideoId?: string | null;
  /** Set null to simulate a target with no linked PlatformPost. */
  noPlatformPost?: boolean;
}
function target(stub: TargetStub) {
  if (stub.noPlatformPost) return { platformPost: null };
  return {
    platformPost: {
      viewCount: stub.viewCount ?? null,
      manualEarningsOverride: stub.override ?? null,
      unifiedVideoLink: stub.unifiedVideoId
        ? { unifiedVideoId: stub.unifiedVideoId }
        : null,
    },
  };
}

interface PostStub {
  userId: string;
  campaignName?: string | null;
  brandId?: string | null;
  brandName?: string | null;
  /** Campaign CURRENT pay rate (drives base/bonus for every attributed target). */
  pay?: number | null;
  minViews?: number;
  bonuses?: { views: number; bonus: number }[] | null;
  mode?: string;
  /** CPM lane (flat $ per 1000 views) + its composition mode. */
  cpmRate?: number | null;
  cpmMode?: string;
  cpmMinViews?: number | null;
  targets?: ReturnType<typeof target>[];
}
function post(stub: PostStub) {
  return {
    userId: stub.userId,
    campaign:
      stub.campaignName === null
        ? null
        : {
            name: stub.campaignName ?? "Campaign",
            brandId: stub.brandId ?? null,
            brand: stub.brandId
              ? { brandName: stub.brandName ?? null, name: null }
              : null,
            paymentPerVideo: stub.pay ?? null,
            basePayMinViews: stub.minViews ?? 0,
            viewBonuses: stub.bonuses ?? null,
            viewBonusMode: stub.mode ?? "MAX",
            cpmRate: stub.cpmRate ?? null,
            cpmViewUnit: 1000,
            cpmCapViews: null,
            cpmTiers: null,
            cpmMode: stub.cpmMode ?? "ADD",
            cpmMinViews: stub.cpmMinViews ?? null,
          },
    targets: stub.targets ?? [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
});

describe("aggregateCampaigns · empty community (no members)", () => {
  it("returns a fully empty bundle without querying", async () => {
    const data = await aggregateCampaigns([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
    expect(data).toEqual({
      performance: [],
      creatorsPerCampaign: [],
      brands: [],
      leaderboard: [],
    });
  });
});

describe("aggregateCampaigns · members with zero attributed posts", () => {
  it("returns empty arrays when no PUBLISHED+campaign posts exist", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    const data = await aggregateCampaigns(["a", "b"]);
    expect(data.performance).toEqual([]);
    expect(data.creatorsPerCampaign).toEqual([]);
    expect(data.brands).toEqual([]);
    expect(data.leaderboard).toEqual([]);

    // Attribution query: grouped by member userId across ALL campaigns
    // (campaignId: not null), never a concrete campaignId — the BUG A guard.
    const where = mockPrisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["a", "b"]);
    expect(where.status).toBe("PUBLISHED");
    expect(typeof where.campaignId).not.toBe("string");
  });
});

describe("aggregateCampaigns · member with no campaigns", () => {
  it("skips posts whose campaign is null (no attribution row)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: null,
        targets: [target({ viewCount: 5000 })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    expect(data.performance).toEqual([]);
    expect(data.leaderboard).toEqual([]);
  });
});

describe("aggregateCampaigns · all-null viewCounts", () => {
  it("coalesces null views to 0 across the campaign rollup (no NaN)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Spring",
        targets: [target({ viewCount: null }), target({ viewCount: null })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    const row = data.performance.find((r) => r.campaign === "Spring")!;
    expect(row.views).toBe(0);
    expect(Number.isNaN(row.views)).toBe(false);
    expect(row.earnings).toBe(0);
    // Two standalone targets → 2 de-duped videos, 1 creator.
    expect(row.videos).toBe(2);
    expect(row.creatorCount).toBe(1);
  });
});

describe("aggregateCampaigns · posts with no linked PlatformPost", () => {
  it("ignores targets with a null platformPost but keeps the campaign row at 0", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Ghost",
        targets: [target({ noPlatformPost: true }), target({ noPlatformPost: true })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    const row = data.performance.find((r) => r.campaign === "Ghost")!;
    expect(row.views).toBe(0);
    expect(row.videos).toBe(0);
    expect(row.earnings).toBe(0);
    // The creator is still associated with the campaign (the post exists), but
    // contributes no attributed video.
    expect(row.creatorCount).toBe(0);
  });
});

describe("aggregateCampaigns · single member, real attribution", () => {
  it("sums views, counts videos, accrues earnings and ranks the leaderboard", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "solo",
        campaignName: "Summer Drop",
        brandId: "brand-x",
        brandName: "BrandX",
        pay: 100,
        targets: [target({ viewCount: 1000 })],
      }),
      post({
        userId: "solo",
        campaignName: "Holiday Push",
        brandId: "brand-y",
        brandName: "BrandY",
        pay: 250,
        targets: [target({ viewCount: 4000 })],
      }),
    ]);

    const data = await aggregateCampaigns(["solo"]);

    // Performance sorted by views desc → Holiday Push (4000) first.
    expect(data.performance.map((r) => r.campaign)).toEqual([
      "Holiday Push",
      "Summer Drop",
    ]);
    const holiday = data.performance[0];
    expect(holiday.views).toBe(4000);
    expect(holiday.videos).toBe(1);
    expect(holiday.earnings).toBe(250);
    expect(holiday.creatorCount).toBe(1);

    // Leaderboard ranks 1-based by views.
    expect(data.leaderboard[0]).toMatchObject({ rank: 1, campaign: "Holiday Push", views: 4000 });
    expect(data.leaderboard[1]).toMatchObject({ rank: 2, campaign: "Summer Drop", views: 1000 });

    // Brand breakdown: each brand rolled up from its attributed posts.
    const byBrand = Object.fromEntries(data.brands.map((b) => [b.brand, b]));
    expect(byBrand["BrandX"].views).toBe(1000);
    expect(byBrand["BrandX"].earnings).toBe(100);
    expect(byBrand["BrandY"].views).toBe(4000);
    expect(byBrand["BrandY"].earnings).toBe(250);
  });
});

describe("aggregateCampaigns · same campaign name across members", () => {
  it("rolls a recurring campaign NAME into one row across members (layer above brands)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Summer Drop",
        targets: [target({ viewCount: 1000 })],
      }),
      post({
        userId: "b",
        campaignName: "Summer Drop",
        targets: [target({ viewCount: 2000 })],
      }),
    ]);

    const data = await aggregateCampaigns(["a", "b"]);

    // ONE row for "Summer Drop", summed across both members.
    expect(data.performance).toHaveLength(1);
    const row = data.performance[0];
    expect(row.campaign).toBe("Summer Drop");
    expect(row.views).toBe(3000);
    expect(row.videos).toBe(2);
    // Distinct creators across the campaign.
    expect(row.creatorCount).toBe(2);
    expect(data.creatorsPerCampaign[0]).toEqual({
      campaign: "Summer Drop",
      creatorCount: 2,
    });
  });
});

describe("aggregateCampaigns · creator on multiple platforms (dedup)", () => {
  it("pays a cross-platform UnifiedVideo once but counts raw reach for views", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "m1",
        campaignName: "Launch",
        brandId: "brand-z",
        brandName: "BrandZ",
        pay: 300,
        targets: [
          target({ viewCount: 1000, unifiedVideoId: "uv-1" }),
          target({ viewCount: 5000, unifiedVideoId: "uv-1" }),
          target({ viewCount: 2000, unifiedVideoId: "uv-1" }),
        ],
      }),
    ]);

    const data = await aggregateCampaigns(["m1"]);
    const row = data.performance[0];
    // Views = raw reach across the 3 platform targets.
    expect(row.views).toBe(8000);
    // ONE de-duped video.
    expect(row.videos).toBe(1);
    // Pay ONCE ($300), not $900.
    expect(row.earnings).toBe(300);
    expect(row.creatorCount).toBe(1);

    // Brand row mirrors the de-dup.
    expect(data.brands[0]).toMatchObject({ brand: "BrandZ", views: 8000, earnings: 300, creatorCount: 1 });
  });
});

describe("aggregateCampaigns · base-pay min-views gate", () => {
  it("withholds base pay below the campaign min-views floor (no NaN)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Gated",
        pay: 200,
        minViews: 1000,
        targets: [
          // 50 views < 1000 floor → $0 base pay.
          target({ viewCount: 50 }),
          // 2000 views >= floor → full $200.
          target({ viewCount: 2000 }),
        ],
      }),
    ]);

    const data = await aggregateCampaigns(["a"]);
    const row = data.performance[0];
    expect(row.views).toBe(2050);
    expect(row.videos).toBe(2);
    // Only the above-floor target pays.
    expect(row.earnings).toBe(200);
    expect(Number.isNaN(row.earnings)).toBe(false);
  });
});

describe("aggregateCampaigns · current campaign rate + overrides", () => {
  it("pays attributed posts at the campaign's CURRENT rate, not a per-post snapshot", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Now",
        pay: 75,
        // Plain targets with no snapshot — the current rate still pays them.
        targets: [target({ viewCount: 1000 }), target({ viewCount: 2000 })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    const row = data.performance[0];
    expect(row.earnings).toBe(150); // 2 videos × $75 current rate
  });

  it("applies a manual override OVERRIDE-FIRST on a standalone attributed post", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Override",
        pay: 50,
        targets: [
          target({ viewCount: 1000, override: 123 }), // override → $123, not $50
          target({ viewCount: 1000 }), // plain → $50 base
        ],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    expect(data.performance[0].earnings).toBe(173);
  });

  it("pays an overridden cross-platform UnifiedVideo its override ONCE", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "OverrideUV",
        pay: 50,
        targets: [
          // Override on the non-winning row still wins for the whole group.
          target({ viewCount: 1000, unifiedVideoId: "uv-1", override: 88 }),
          target({ viewCount: 5000, unifiedVideoId: "uv-1" }),
        ],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    const row = data.performance[0];
    expect(row.videos).toBe(1);
    expect(row.earnings).toBe(88); // override once, not $50 base, not $176
  });

  it("pays $0 when the campaign has no current rate set", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "Unpaid",
        pay: null,
        targets: [target({ viewCount: 9999 })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    expect(data.performance[0].earnings).toBe(0);
  });
});

// ── cpmMode REPLACE lane composition (Bugbot, PR #341) ──────────────────────
//
// REPLACE is non-additive: composing max(base, cpm) PER VIDEO then summing
// inflates the total (sum of maxes >= max of sums) and disagrees with the
// canonical computeAggregatePay member rollup. The deal's lane SUMS must be
// composed once. Fixture: $25 base/video, CPM $10 per 1k views, REPLACE.
// video A: 100 views   → base 25, cpm 1    (base-dominant)
// video B: 10,000 views → base 25, cpm 100 (cpm-dominant)
// Lane sums: base 50, cpm 101 → max = 101. The per-video bug paid
// max(25,1) + max(25,100) = 125.

describe("aggregateCampaigns · cpmMode REPLACE composes on lane SUMS", () => {
  it("a two-video REPLACE deal pays max(baseSum, cpmSum), not the sum of per-video maxes", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "CPM Deal",
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
        targets: [target({ viewCount: 100 }), target({ viewCount: 10_000 })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    expect(data.performance[0].earnings).toBe(101);
  });

  it("ADD mode is composition-order invariant (lanes simply sum)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "CPM Deal",
        pay: 25,
        cpmRate: 10,
        cpmMode: "ADD",
        targets: [target({ viewCount: 100 }), target({ viewCount: 10_000 })],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    expect(data.performance[0].earnings).toBe(151);
  });

  it("composition is per MEMBER deal: two members on one campaign never cross-compose", async () => {
    // Each member has one base-dominant and one cpm-dominant video.
    // Per-member: max(50, 101) = 101 → campaign total 202. A group-wide
    // composition would compute max(100, 202) = 202 too — so pin the split
    // with asymmetric members instead: member b is cpm-only-dominant.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "CPM Deal",
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
        targets: [target({ viewCount: 100 })], // a: base 25 vs cpm 1 → 25
      }),
      post({
        userId: "b",
        campaignName: "CPM Deal",
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
        targets: [target({ viewCount: 10_000 })], // b: base 25 vs cpm 100 → 100
      }),
    ]);
    const data = await aggregateCampaigns(["a", "b"]);
    // Campaign-wide composition would give max(50, 101) = 101; the canonical
    // per-member deal composition gives 25 + 100 = 125.
    expect(data.performance[0].earnings).toBe(125);
  });

  it("an overridden video bypasses the lanes (override outside the REPLACE max)", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      post({
        userId: "a",
        campaignName: "CPM Deal",
        pay: 25,
        cpmRate: 10,
        cpmMode: "REPLACE",
        targets: [
          target({ viewCount: 100, override: 7 }), // pays exactly 7, no lanes
          target({ viewCount: 10_000 }), // lanes: base 25, cpm 100 → max 100
        ],
      }),
    ]);
    const data = await aggregateCampaigns(["a"]);
    expect(data.performance[0].earnings).toBe(107);
  });
});
