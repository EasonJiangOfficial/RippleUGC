/**
 * Tests for GET /api/brand/creators/[id]/videos
 *
 * Covers:
 *  - 401 when unauthenticated
 *  - 403 when the creator is not a member of the caller's brand
 *  - computed pay: base/bonus at the campaign's current rate
 *  - manualEarningsOverride wins over computed pay
 *  - excludeFromEarnings → $0 / excluded
 *  - cross-platform group (unifiedVideoId) collapses to ONE video paid on the
 *    best (most-viewed) platform
 *  - MEMBER VISIBILITY: the member's personal-campaign / no-campaign posts
 *    are appended as zero-pay display rows (onCampaign: false) that NEVER
 *    touch totalEarnings or the bonus aggregate; another brand's campaign
 *    accounts can never match the widened scope (the privacy guard);
 *  - campaignAccountCount + visibleAccountCount: the combined Videos card's
 *    empty-state signals
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    brandMembership: { findUnique: vi.fn() },
    platformPost: { findMany: vi.fn() },
    connectedAccount: { count: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { GET } from "@/app/api/brand/creators/[id]/videos/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function req(query = "") {
  return new NextRequest(
    `http://localhost/api/brand/creators/x/videos${query}`,
  );
}

function authedBrand() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

/** A PlatformPost row shaped as the route selects it. */
function pp(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    viewCount: 0,
    mediaUrl: null,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    manualEarningsOverride: null,
    unifiedVideoLink: null,
    connectedAccount: { campaign: null },
    ...over,
  };
}

/** A personal-campaign post as the DISPLAY-ONLY lens selects it (narrow). */
function ppPersonal(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pp-personal-1",
    platform: "TIKTOK",
    viewCount: 0,
    mediaUrl: null,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    unifiedVideoLink: null,
    ...over,
  };
}

/**
 * Route the ONE platformPost.findMany mock by lens: the payable query pins
 * `campaign.brandId` on the account scope; the display-only personal query carries
 * an OR scope instead; the UNWINDOWED group-id query is
 * the only one filtering on `unifiedVideoLink` in its where.
 *
 * `brandGroupIds` (optional) stages the unwindowed group-id query directly —
 * for the windowed dedupe-skip regression where the payable copy sits
 * OUTSIDE the requested window. Default derives the groups from `brand`,
 * which matches the unwindowed behavior for every test with no window.
 */
function setPosts(
  brand: unknown[],
  personal: unknown[] = [],
  brandGroupIds?: string[],
) {
  mocks.prisma.platformPost.findMany.mockImplementation(
    async (args: {
      where: {
        connectedAccount: Record<string, unknown>;
        unifiedVideoLink?: unknown;
      };
    }) => {
      if (args.where.unifiedVideoLink !== undefined) {
        if (brandGroupIds) {
          return brandGroupIds.map((id) => ({
            unifiedVideoLink: { unifiedVideoId: id },
          }));
        }
        return (
          brand as Array<{
            unifiedVideoLink?: { unifiedVideoId: string } | null;
          }>
        ).filter((p) => p.unifiedVideoLink != null);
      }
      return args.where.connectedAccount.campaign !== undefined
        ? brand
        : personal;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  authedBrand();
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.prisma.connectedAccount.count.mockResolvedValue(1);
  setPosts([]);
  mocks.getOrCreateBrandCampaign.mockResolvedValue({
    id: "camp-1",
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: [{ views: 100000, bonus: 100 }],
    viewBonusMode: "REPLACE",
  });
});

describe("GET /api/brand/creators/[id]/videos — auth", () => {
  it("returns 401 when not authenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 when the creator is not a member of the brand", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(403);
    // Must NOT leak the breakdown — no platformPost query runs.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes the platformPost query to this brand's campaigns + creator + connected accounts", async () => {
    setPosts([]);
    await GET(req(), params());
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectedAccount: {
            userId: CREATOR_ID,
            campaign: { brandId: BRAND_ID },
            // The canonical brand lens — a disconnected account's old videos
            // must not count or pay (cross-brand isolation rides on
            // campaign.brandId: another brand's campaign accounts never match).
            disconnectedAt: null,
          },
        },
      }),
    );
  });
});

describe("GET /api/brand/creators/[id]/videos — computed pay", () => {
  it("pays base when views clear the min-views gate", async () => {
    setPosts([
      pp({ id: "pp-base", viewCount: 5000 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].basePay).toBe(25);
    expect(body.videos[0].totalPay).toBe(25);
    expect(body.totalEarnings).toBe(25);
  });

  it("pays posts on a creator-owned campaign for this brand, using that campaign's fallback rate", async () => {
    setPosts([
      pp({
        id: "pp-creator-campaign",
        viewCount: 5000,
        connectedAccount: {
          campaign: {
            paymentPerVideo: 75,
            basePayMinViews: 1000,
            viewBonuses: [],
            viewBonusMode: "REPLACE",
            cpmRate: null,
            cpmViewUnit: 1000,
            cpmCapViews: null,
            cpmTiers: null,
            cpmMode: "ADD",
            cpmMinViews: null,
          },
        },
      }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].onCampaign).toBe(true);
    expect(body.videos[0].basePay).toBe(75);
    expect(body.totalEarnings).toBe(75);
  });

  it("pays $0 base when views are under the min-views gate", async () => {
    setPosts([
      pp({ id: "pp-low", viewCount: 500 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].basePay).toBe(0);
    expect(body.videos[0].totalPay).toBe(0);
  });

  it("manualEarningsOverride wins over computed pay", async () => {
    setPosts([
      pp({ id: "pp-ov", viewCount: 5000, manualEarningsOverride: 99 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].hasOverride).toBe(true);
    expect(body.videos[0].totalPay).toBe(99);
    // Base/bonus are bypassed entirely by the override.
    expect(body.videos[0].basePay).toBe(0);
  });

  it("excludeFromEarnings → $0 and flagged excluded", async () => {
    setPosts([
      pp({ id: "pp-x", viewCount: 5000, excludeFromEarnings: true }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].excluded).toBe(true);
    expect(body.videos[0].totalPay).toBe(0);
    expect(body.totalEarnings).toBe(0);
  });

  it("collapses a cross-platform group into ONE video paid on the best platform", async () => {
    setPosts([
      pp({
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 2000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 8000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    // One group, not two — paid ONCE.
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].earningId).toBe("uv-1");
    expect(body.videos[0].unifiedVideoId).toBe("uv-1");
    // Best platform (TikTok, 8000 views) drives pay + reported views.
    expect(body.videos[0].bestPlatform).toBe("TIKTOK");
    expect(body.videos[0].views).toBe(8000);
    expect(body.videos[0].basePay).toBe(25);
    // Base pay charged ONCE despite two platform rows.
    expect(body.totalEarnings).toBe(25);
  });
});

describe("GET /api/brand/creators/[id]/videos — aggregate bonus (Codex #221)", () => {
  it("applies ONE aggregate view bonus, not a per-video bonus (no double-count)", async () => {
    // Each video INDIVIDUALLY clears the 100k tier; the old per-video code
    // would have paid the $100 bonus TWICE. The bonus must be ONE aggregate
    // line, and per-video rows carry bonusPay: 0.
    setPosts([
      pp({ id: "pp-a", viewCount: 120000 }),
      pp({ id: "pp-b", viewCount: 150000 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.videos).toHaveLength(2);
    // No per-video bonus — it lives on the aggregate `bonus` line only.
    expect(body.videos.every((v: { bonusPay: number }) => v.bonusPay === 0)).toBe(
      true,
    );
    // ONE bonus tier ($100), not two.
    expect(body.bonus.amount).toBe(100);
    expect(body.bonus.mode).toBe("REPLACE");
    expect(body.bonus.totalViews).toBe(270000);
    // REPLACE: max(baseSum=50, bonus=100) = 100. NOT 50 + 100 + 100.
    expect(body.totalEarnings).toBe(100);
  });

  it("aggregates views so a tier is reached only across videos, never per-video", async () => {
    // Neither video reaches 100k alone (old per-video bonus = 0), but summed
    // they cross the tier → the aggregate bonus pays $100.
    setPosts([
      pp({ id: "pp-a", viewCount: 60000 }),
      pp({ id: "pp-b", viewCount: 60000 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.bonus.totalViews).toBe(120000);
    expect(body.bonus.amount).toBe(100);
    // REPLACE: max(baseSum=50, bonus=100) = 100.
    expect(body.totalEarnings).toBe(100);
  });

  it("STACK mode adds the single aggregate bonus on top of summed base pay", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "STACK",
    });
    setPosts([
      pp({ id: "pp-a", viewCount: 120000 }),
      pp({ id: "pp-b", viewCount: 150000 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.bonus.mode).toBe("STACK");
    expect(body.bonus.amount).toBe(100);
    // STACK: baseSum(50) + ONE bonus(100) = 150 — bonus added ONCE.
    expect(body.totalEarnings).toBe(150);
    expect(body.bonus.basePay).toBe(50);
  });

  it("excluded video's views do NOT count toward the aggregate bonus", async () => {
    setPosts([
      pp({ id: "pp-keep", viewCount: 60000 }),
      // Excluded — its 60k views must not push the aggregate over the tier.
      pp({ id: "pp-x", viewCount: 60000, excludeFromEarnings: true }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.bonus.totalViews).toBe(60000);
    expect(body.bonus.amount).toBe(0);
    // Only the kept video's base pay; no bonus tier reached.
    expect(body.totalEarnings).toBe(25);
  });

  it("override video pays its override but its views still feed the aggregate bonus", async () => {
    setPosts([
      pp({ id: "pp-ov", viewCount: 60000, manualEarningsOverride: 40 }),
      pp({ id: "pp-base", viewCount: 60000 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    // Summed views (120k) clear the tier even though neither alone does.
    expect(body.bonus.totalViews).toBe(120000);
    expect(body.bonus.amount).toBe(100);
    // basePay line = override(40) + base(25) = 65.
    expect(body.bonus.basePay).toBe(65);
    // REPLACE: max(base+override=65, bonus=100)=100, + overrideSum already in
    // base... canonical: max(baseSum=25, bonus=100)=100, + overrideSum(40)=140.
    expect(body.totalEarnings).toBe(140);
  });
});

describe("GET /api/brand/creators/[id]/videos — CPM component", () => {
  it("per-video CPM from the snapshot shows on the row and in totalEarnings", async () => {
    // CPM-only snapshot deal: paymentPerVideoSnapshot null = no base pay on
    // that deal (the snapshot IS the deal — no fallback to current rate).
    setPosts([
      pp({
        id: "pp-cpm",
        viewCount: 50000,
        cpmRateSnapshot: 2,
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: null,
        cpmTiersSnapshot: null,
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].cpmPay).toBe(100); // 50k × $2/1k
    expect(body.videos[0].basePay).toBe(0);
    expect(body.videos[0].totalPay).toBe(100);
    expect(body.cpm.amount).toBe(100);
    expect(body.totalEarnings).toBe(100);
  });

  it("base + CPM + bonus: REPLACE replaces BASE only — CPM never erased", async () => {
    setPosts([
      pp({
        id: "pp-1",
        viewCount: 120000,
        paymentPerVideoSnapshot: 25,
        basePayMinViewsSnapshot: 1000,
        viewBonusesSnapshot: [{ views: 100000, bonus: 100 }],
        viewBonusModeSnapshot: "REPLACE",
        cpmRateSnapshot: 2,
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: null,
        cpmTiersSnapshot: null,
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].basePay).toBe(25);
    expect(body.videos[0].cpmPay).toBe(240);
    expect(body.videos[0].totalPay).toBe(265); // own contribution: base + cpm
    expect(body.bonus.amount).toBe(100);
    // REPLACE: max(25, 100) + 240 = 340.
    expect(body.totalEarnings).toBe(340);
  });

  it("manually-overridden video earns NO CPM", async () => {
    setPosts([
      pp({
        id: "pp-ov-cpm",
        viewCount: 50000,
        manualEarningsOverride: 70,
        cpmRateSnapshot: 2,
        cpmViewUnitSnapshot: 1000,
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].cpmPay).toBe(0);
    expect(body.videos[0].totalPay).toBe(70);
    expect(body.totalEarnings).toBe(70);
  });

  it("rate block exposes the campaign's CPM config for the UI", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [],
      viewBonusMode: "REPLACE",
      cpmRate: 2,
      cpmViewUnit: 1000,
      cpmCapViews: 500000,
      cpmTiers: [{ views: 500000, ratePerUnit: 1.5 }],
    });
    setPosts([]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.rate.cpmRate).toBe(2);
    expect(body.rate.cpmViewUnit).toBe(1000);
    expect(body.rate.cpmCapViews).toBe(500000);
    expect(body.rate.cpmTiers).toEqual([{ views: 500000, ratePerUnit: 1.5 }]);
  });
});

describe("GET /api/brand/creators/[id]/videos — canonical per-video attribution", () => {
  // Hand-computed STACK fixture (the spec's 2-platform group + ungrouped
  // post): rate $25/video over 1k views, ONE $100 bonus at 100k aggregate
  // views.
  //   group uv-1: IG 30k + TT 90k → best TT 90k
  //   standalone: TT 30k
  //   aggregate views = 90k + 30k = 120k ≥ 100k → bonus $100
  //   STACK total = 25 + 25 + 100 = $150
  //   attribution by view share: group 90/120 = 0.75 → $75; solo 0.25 → $25
  //   → attributedTotals $100 + $50 = $150 = totalEarnings exactly.
  function stackFixture() {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "STACK",
    });
    setPosts([
      pp({
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 30000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 90000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({ id: "pp-solo", platform: "TIKTOK", viewCount: 30000 }),
    ]);
  }

  it("STACK: distributes the ONE bonus by best-platform view share; rows sum to the total", async () => {
    stackFixture();
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.totalEarnings).toBe(150);
    const group = body.videos.find(
      (v: { earningId: string }) => v.earningId === "uv-1",
    );
    const solo = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-solo",
    );
    // Group: own base $25 + 0.75 × $100 bonus = $100.
    expect(group.attributedBonus).toBe(75);
    expect(group.attributedTotal).toBe(100);
    // Standalone: own base $25 + 0.25 × $100 bonus = $50.
    expect(solo.attributedBonus).toBe(25);
    expect(solo.attributedTotal).toBe(50);
    // Per-video display amounts reconcile with the canonical total.
    expect(group.attributedTotal + solo.attributedTotal).toBe(
      body.totalEarnings,
    );
  });

  it("REPLACE-dominated: the bonus pool IS the pay; shares still sum to the total", async () => {
    stackFixture();
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "REPLACE",
    });
    const res = await GET(req(), params());
    const body = await res.json();

    // REPLACE: max(baseSum 50, bonus 100) = 100.
    expect(body.totalEarnings).toBe(100);
    const group = body.videos.find(
      (v: { earningId: string }) => v.earningId === "uv-1",
    );
    const solo = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-solo",
    );
    // The whole pool is the bonus: group 0.75 × $100 = $75, solo $25.
    expect(group.attributedTotal).toBe(75);
    expect(solo.attributedTotal).toBe(25);
    expect(group.attributedTotal + solo.attributedTotal).toBe(
      body.totalEarnings,
    );
  });

  it("an irrelevant video attributes $0 and the survivor absorbs the whole bonus", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "STACK",
    });
    setPosts([
      pp({ id: "pp-keep", viewCount: 120000 }),
      pp({
        id: "pp-irr",
        viewCount: 60000,
        markedIrrelevantAt: new Date("2026-05-02T00:00:00Z"),
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    const keep = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-keep",
    );
    const irr = body.videos.find(
      (v: { earningId: string }) => v.earningId === "pp-irr",
    );
    expect(irr.attributedTotal).toBe(0);
    expect(irr.attributedBonus).toBe(0);
    // Sole survivor: base $25 + the whole $100 bonus.
    expect(keep.attributedBonus).toBe(100);
    expect(keep.attributedTotal).toBe(125);
    expect(body.totalEarnings).toBe(125);
  });

  it("an overridden video that is marked irrelevant attributes $0 (not its override)", async () => {
    setPosts([
      pp({
        id: "pp-ov-irr",
        viewCount: 5000,
        manualEarningsOverride: 99,
        markedIrrelevantAt: new Date("2026-05-02T00:00:00Z"),
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].attributedTotal).toBe(0);
    expect(body.totalEarnings).toBe(0);
  });

  it("an overridden (relevant) video attributes exactly its override amount", async () => {
    setPosts([
      pp({ id: "pp-ov", viewCount: 5000, manualEarningsOverride: 99 }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos[0].attributedBonus).toBe(0);
    expect(body.videos[0].attributedTotal).toBe(99);
    expect(body.totalEarnings).toBe(99);
  });
});

describe("GET /api/brand/creators/[id]/videos — Mark Irrelevant", () => {
  it("a marked-irrelevant video STAYS listed but pays $0 (composes with excluded)", async () => {
    setPosts([
      pp({
        id: "pp-irr",
        viewCount: 5000,
        markedIrrelevantAt: new Date("2026-05-02T00:00:00Z"),
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    // The row does NOT vanish — the brand needs to see + undo it.
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].markedIrrelevant).toBe(true);
    // It was NOT pay-excluded via the match toggle — the two states are
    // reported separately so the UI can distinguish them.
    expect(body.videos[0].excluded).toBe(false);
    expect(body.videos[0].totalPay).toBe(0);
    expect(body.totalEarnings).toBe(0);
  });

  it("a marked-irrelevant video's views do NOT count toward the aggregate bonus", async () => {
    setPosts([
      pp({ id: "pp-keep", viewCount: 60000 }),
      // Irrelevant — its 60k views must not push the aggregate over the tier.
      pp({
        id: "pp-irr",
        viewCount: 60000,
        markedIrrelevantAt: new Date("2026-05-02T00:00:00Z"),
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.bonus.totalViews).toBe(60000);
    expect(body.bonus.amount).toBe(0);
    // Only the kept video's base pay; no bonus tier reached.
    expect(body.totalEarnings).toBe(25);
  });

  it("ANY flagged platform row marks the whole cross-platform group irrelevant", async () => {
    setPosts([
      pp({
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 9000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 4000,
        markedIrrelevantAt: new Date("2026-05-02T00:00:00Z"),
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].markedIrrelevant).toBe(true);
    expect(body.videos[0].totalPay).toBe(0);
    expect(body.totalEarnings).toBe(0);
  });
});

describe("GET /api/brand/creators/[id]/videos — pay-cycle window (?start/&end)", () => {
  const START = "2026-05-01T00:00:00.000Z";
  const END = "2026-06-01T00:00:00.000Z";

  it("windows the query on postedAt: gte start (inclusive), lt end (EXCLUSIVE)", async () => {
    setPosts([]);
    const res = await GET(req(`?start=${START}&end=${END}`), params());
    expect(res.status).toBe(200);
    // The boundary contract mirrors lib/pay-cycle-service.ts: a post at
    // exactly periodStart is IN, a post at exactly periodEnd is OUT (it
    // belongs to the next cycle only — never paid twice).
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectedAccount: {
            userId: CREATOR_ID,
            campaign: { brandId: BRAND_ID },
            disconnectedAt: null,
          },
          postedAt: { gte: new Date(START), lt: new Date(END) },
        },
      }),
    );
  });

  it("supports an open-ended window (start only → gte only)", async () => {
    setPosts([]);
    await GET(req(`?start=${START}`), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.postedAt).toEqual({ gte: new Date(START) });
  });

  it("omits the postedAt clause entirely when no window is given (back-compat)", async () => {
    setPosts([]);
    await GET(req(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.postedAt).toBeUndefined();
  });

  it("rejects an unparseable start date with 400 before any data access", async () => {
    const res = await GET(req("?start=not-a-date"), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects an unparseable end date with 400 before any data access", async () => {
    const res = await GET(req(`?start=${START}&end=garbage`), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects end <= start with 400", async () => {
    const res = await GET(req(`?start=${END}&end=${START}`), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("computes the aggregate bonus over the WINDOWED set only (cycle parity)", async () => {
    // Full history: two 60k videos would aggregate 120k views and clear the
    // 100k tier (REPLACE → $100; see the aggregate-bonus suite above). With
    // the window keeping only ONE of them, the aggregate is 60k → NO bonus,
    // and the total is that video's $25 base — exactly how one pay cycle
    // would pay this window via computeAggregatePay.
    setPosts([
      pp({
        id: "pp-in",
        viewCount: 60000,
        postedAt: new Date("2026-05-10T00:00:00Z"),
      }),
    ]);
    const res = await GET(req(`?start=${START}&end=${END}`), params());
    const body = await res.json();
    expect(body.bonus.totalViews).toBe(60000);
    expect(body.bonus.amount).toBe(0);
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].attributedTotal).toBe(25);
    expect(body.totalEarnings).toBe(25);
  });
});

describe("GET /api/brand/creators/[id]/videos — campaignAccountCount (empty-state signal)", () => {
  it("counts ONLY accounts attached to THIS brand's campaign (privacy guard)", async () => {
    setPosts([]);
    mocks.prisma.connectedAccount.count.mockResolvedValue(0);
    const res = await GET(req(), params());
    const body = await res.json();
    // 0 even if the creator has accounts on their OWN personal campaigns —
    // the count's where clause must carry the same lens as the post query
    // (campaignId + disconnectedAt: null), never a bare userId filter.
    expect(body.campaignAccountCount).toBe(0);
    expect(mocks.prisma.connectedAccount.count).toHaveBeenCalledWith({
      where: {
        userId: CREATOR_ID,
        campaign: { brandId: BRAND_ID },
        disconnectedAt: null,
      },
    });
  });

  it("reports the attached-account count alongside the breakdown payload", async () => {
    setPosts([]);
    mocks.prisma.connectedAccount.count.mockResolvedValue(2);
    const res = await GET(req(), params());
    const body = await res.json();
    // Accounts attached, zero synced posts → the UI's "sync pending" state.
    expect(body.campaignAccountCount).toBe(2);
    expect(body.videos).toEqual([]);
    // The breakdown shape is untouched (additive field only).
    expect(body).toHaveProperty("totalEarnings");
    expect(body).toHaveProperty("rate");
  });
});

describe("GET /api/brand/creators/[id]/videos — member visibility (lens matrix)", () => {
  it("pins the display-only personal lens: personal campaigns + no campaign, NEVER another brand", async () => {
    setPosts([]);
    await GET(req(), params());
    // The second findMany is the display-only personal lens. Its account
    // scope is structural: a campaign with ANY non-null brandId (this brand's
    // campaign included — those posts ride the payable lens) can never match.
    const personalArg = mocks.prisma.platformPost.findMany.mock.calls.find(
      (c) => c[0].where.connectedAccount.OR !== undefined,
    )![0];
    expect(personalArg.where).toEqual({
      connectedAccount: {
        userId: CREATOR_ID,
        disconnectedAt: null,
        OR: [{ campaignId: null }, { campaign: { brandId: null } }],
      },
    });
    // Narrow select — NO pay columns may ever feed the display rows.
    expect(personalArg.select).toEqual({
      id: true,
      platform: true,
      viewCount: true,
      mediaUrl: true,
      postedAt: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    });
  });

  it("(a) brand-campaign accounts only — unchanged payable rows, onCampaign: true", async () => {
    setPosts([pp({ id: "pp-brand", viewCount: 5000 })]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].onCampaign).toBe(true);
    expect(body.videos[0].attributedTotal).toBe(25);
    expect(body.totalEarnings).toBe(25);
  });

  it("(b) personal accounts only — display rows render with $0 and pay totals stay 0", async () => {
    setPosts([], [ppPersonal({ id: "pp-p", viewCount: 250000 })]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0]).toMatchObject({
      earningId: "pp-p",
      onCampaign: false,
      excluded: false,
      markedIrrelevant: false,
      hasOverride: false,
      basePay: 0,
      cpmPay: 0,
      totalPay: 0,
      attributedBonus: 0,
      attributedTotal: 0,
    });
    // 250k personal views: NO base, NO bonus tier, nothing in any total.
    expect(body.totalEarnings).toBe(0);
    expect(body.bonus.amount).toBe(0);
    expect(body.bonus.totalViews).toBe(0);
  });

  it("(c) both — merged ledger, newest first, totals equal the brand-only computation", async () => {
    // Hand-computed: brand 60k + 60k = 120k aggregate ≥ 100k tier → REPLACE
    // max(baseSum 50, bonus 100) = $100. The personal 999k-view post would
    // have blown past every tier if it leaked into the aggregate.
    setPosts(
      [
        pp({
          id: "pp-b1",
          viewCount: 60000,
          postedAt: new Date("2026-05-03T00:00:00Z"),
        }),
        pp({
          id: "pp-b2",
          viewCount: 60000,
          postedAt: new Date("2026-05-01T00:00:00Z"),
        }),
      ],
      [
        ppPersonal({
          id: "pp-p1",
          viewCount: 999000,
          postedAt: new Date("2026-05-02T00:00:00Z"),
        }),
      ],
    );
    const res = await GET(req(), params());
    const body = await res.json();

    // Identical money to the brand-only run (the aggregate-bonus suite).
    expect(body.totalEarnings).toBe(100);
    expect(body.bonus.amount).toBe(100);
    expect(body.bonus.totalViews).toBe(120000);

    // Merged, newest first, the personal row interleaved by postedAt.
    expect(body.videos.map((v: { earningId: string }) => v.earningId)).toEqual(
      ["pp-b1", "pp-p1", "pp-b2"],
    );
    expect(
      body.videos.map((v: { onCampaign: boolean }) => v.onCampaign),
    ).toEqual([true, false, true]);
    // The per-row display money still reconciles to the total over the
    // PAYABLE rows only.
    const payableSum = body.videos
      .filter((v: { onCampaign: boolean }) => v.onCampaign)
      .reduce(
        (sum: number, v: { attributedTotal: number }) =>
          sum + v.attributedTotal,
        0,
      );
    expect(payableSum).toBe(body.totalEarnings);
  });

  it("(c) money: totals are byte-identical with and without personal posts present", async () => {
    const brandRows = () => [
      pp({ id: "pp-b1", viewCount: 60000 }),
      pp({ id: "pp-b2", viewCount: 60000, manualEarningsOverride: 40 }),
    ];
    setPosts(brandRows());
    const baseline = await (await GET(req(), params())).json();

    vi.clearAllMocks();
    authedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
    mocks.prisma.connectedAccount.count.mockResolvedValue(1);
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      id: "camp-1",
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "REPLACE",
    });
    setPosts(brandRows(), [
      ppPersonal({ id: "pp-p1", viewCount: 500000 }),
      ppPersonal({ id: "pp-p2", viewCount: 1 }),
    ]);
    const withPersonal = await (await GET(req(), params())).json();

    expect(withPersonal.totalEarnings).toBe(baseline.totalEarnings);
    expect(withPersonal.bonus).toEqual(baseline.bonus);
    expect(withPersonal.cpm).toEqual(baseline.cpm);
    // Only the display rows were appended.
    expect(withPersonal.videos).toHaveLength(baseline.videos.length + 2);
  });

  it("(d) another brand's accounts can NEVER render: no lens matches them", async () => {
    // Structural pin: the payable lens AND the group-id dedupe query require
    // campaignId = THIS campaign; the personal lens requires campaignId null
    // OR campaign.brandId null. An account on another brand's campaign
    // (campaignId "other-camp", brandId "brand-2") satisfies none of the
    // three queries.
    setPosts([]);
    await GET(req(), params());
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledTimes(3);
    const wheres = mocks.prisma.platformPost.findMany.mock.calls.map(
      (c) => c[0].where.connectedAccount,
    );
    const campaignScoped = wheres.filter((w) => w.campaign !== undefined);
    const personal = wheres.find((w) => w.OR !== undefined)!;
    // Payable lens + group-id dedupe query: both pinned to THIS brand.
    expect(campaignScoped).toHaveLength(2);
    for (const w of campaignScoped) {
      expect(w.campaign).toEqual({ brandId: BRAND_ID });
    }
    expect(personal.OR).toEqual([
      { campaignId: null },
      { campaign: { brandId: null } },
    ]);
  });

  it("(e) disconnected accounts are excluded from BOTH lenses", async () => {
    setPosts([]);
    await GET(req(), params());
    for (const call of mocks.prisma.platformPost.findMany.mock.calls) {
      expect(call[0].where.connectedAccount.disconnectedAt).toBeNull();
    }
  });

  it("groups a cross-platform personal video into ONE $0 display row", async () => {
    setPosts(
      [],
      [
        ppPersonal({
          id: "pp-p-ig",
          platform: "INSTAGRAM",
          viewCount: 2000,
          unifiedVideoLink: { unifiedVideoId: "uv-p" },
        }),
        ppPersonal({
          id: "pp-p-tt",
          platform: "TIKTOK",
          viewCount: 8000,
          unifiedVideoLink: { unifiedVideoId: "uv-p" },
        }),
      ],
    );
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].earningId).toBe("uv-p");
    expect(body.videos[0].bestPlatform).toBe("TIKTOK");
    expect(body.videos[0].views).toBe(8000);
    expect(body.videos[0].platforms).toHaveLength(2);
    expect(body.videos[0].onCampaign).toBe(false);
    expect(body.totalEarnings).toBe(0);
  });

  it("SKIPS a personal post whose group already holds a brand-campaign post (no duplicate row)", async () => {
    // A mixed group violates the same-campaign invariant; fail safe — the
    // paid group row already represents the video, and earningIds must stay
    // unique across the merged ledger.
    setPosts(
      [
        pp({
          id: "pp-b",
          viewCount: 5000,
          unifiedVideoLink: { unifiedVideoId: "uv-mixed" },
        }),
      ],
      [
        ppPersonal({
          id: "pp-p",
          viewCount: 9000,
          unifiedVideoLink: { unifiedVideoId: "uv-mixed" },
        }),
        ppPersonal({ id: "pp-p-solo", viewCount: 100 }),
      ],
    );
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(2);
    const ids = body.videos.map((v: { earningId: string }) => v.earningId);
    expect(ids).toContain("uv-mixed");
    expect(ids).toContain("pp-p-solo");
    // The paid group row is untouched by the personal copy.
    const group = body.videos.find(
      (v: { earningId: string }) => v.earningId === "uv-mixed",
    );
    expect(group.onCampaign).toBe(true);
    expect(group.platforms).toHaveLength(1);
    expect(group.attributedTotal).toBe(25);
    expect(body.totalEarnings).toBe(25);
  });

  it("windows BOTH lenses but NEVER the group-id dedupe query", async () => {
    const START = "2026-05-01T00:00:00.000Z";
    const END = "2026-06-01T00:00:00.000Z";
    setPosts([]);
    await GET(req(`?start=${START}&end=${END}`), params());
    const calls = mocks.prisma.platformPost.findMany.mock.calls as Array<
      [{ where: { postedAt?: unknown; unifiedVideoLink?: unknown } }]
    >;
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      if (call[0].where.unifiedVideoLink !== undefined) {
        // The dedupe-skip set must see ALL cycles — campaign membership is
        // a property of the video, not of the window being viewed (Bugbot).
        expect(call[0].where.postedAt).toBeUndefined();
      } else {
        expect(call[0].where.postedAt).toEqual({
          gte: new Date(START),
          lt: new Date(END),
        });
      }
    }
  });

  it("windowed view SKIPS a personal copy whose campaign twin sits OUTSIDE the window (Bugbot)", async () => {
    // The brand-campaign copy of group uv-x was posted in a PREVIOUS cycle:
    // the windowed payable lens returns nothing, but the unwindowed group
    // query still reports uv-x. The personal copy posted INSIDE this cycle
    // must NOT surface as a "Not on your campaign" row — the video IS on
    // the campaign, just paid in a different cycle.
    const START = "2026-06-01T00:00:00.000Z";
    const END = "2026-07-01T00:00:00.000Z";
    setPosts(
      [],
      [
        ppPersonal({
          id: "pp-p-window",
          postedAt: new Date("2026-06-05T00:00:00Z"),
          unifiedVideoLink: { unifiedVideoId: "uv-x" },
        }),
      ],
      ["uv-x"],
    );
    const res = await GET(req(`?start=${START}&end=${END}`), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(0);
  });

  it("windowed view still shows a personal post whose group has NO campaign twin", async () => {
    const START = "2026-06-01T00:00:00.000Z";
    const END = "2026-07-01T00:00:00.000Z";
    setPosts(
      [],
      [
        ppPersonal({
          id: "pp-p-free",
          postedAt: new Date("2026-06-05T00:00:00Z"),
          unifiedVideoLink: { unifiedVideoId: "uv-personal-only" },
        }),
      ],
      [], // no brand-campaign groups at all
    );
    const res = await GET(req(`?start=${START}&end=${END}`), params());
    const body = await res.json();
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].onCampaign).toBe(false);
  });
});

describe("GET /api/brand/creators/[id]/videos — visibleAccountCount (empty-state signal)", () => {
  it("counts campaign + personal + no-campaign accounts, never another brand's", async () => {
    setPosts([]);
    await GET(req(), params());
    expect(mocks.prisma.connectedAccount.count).toHaveBeenCalledWith({
      where: {
        userId: CREATOR_ID,
        disconnectedAt: null,
        OR: [
          { campaign: { brandId: BRAND_ID } },
          { campaignId: null },
          { campaign: { brandId: null } },
        ],
      },
    });
  });

  it("reports both counts so the card can build the empty-state matrix", async () => {
    setPosts([]);
    mocks.prisma.connectedAccount.count.mockImplementation(
      async (args: { where: Record<string, unknown> }) =>
        args.where.OR ? 3 : 0,
    );
    const res = await GET(req(), params());
    const body = await res.json();
    // 0 campaign accounts but 3 visible (personal) ones — the "showing
    // public content" case, NOT the "has not connected anything" case.
    expect(body.campaignAccountCount).toBe(0);
    expect(body.visibleAccountCount).toBe(3);
  });
});
