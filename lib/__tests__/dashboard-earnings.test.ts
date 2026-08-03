/**
 * Unit tests for lib/dashboard-earnings — the dashboard earnings grouping
 * and calculation logic extracted from app/api/dashboard/route.ts.
 *
 * These tests lock the correctness of the O(n) grouping fix and the
 * earnings math on small fixtures so regressions are caught immediately.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  calcDashboardEarnings,
  calcDashboardEarningsWithOverrides,
  calcSnapshotDashboardEarnings,
  type CampaignConfig,
  type CampaignRateScope,
  type PlatformPostSlim,
  type PlatformPostSlimWithOverride,
  type SnapshotPostRow,
} from "@/lib/dashboard-earnings";

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeConfig(overrides: Partial<CampaignConfig> = {}): CampaignConfig {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: [],
    viewBonusMode: "REPLACE",
    ...overrides,
  };
}

function makePost(
  connectedAccountId: string,
  viewCount: number,
  unifiedVideoId?: string,
): PlatformPostSlim {
  return {
    viewCount,
    connectedAccountId,
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("calcDashboardEarnings", () => {
  it("returns 0 when no posts", () => {
    expect(calcDashboardEarnings([], new Map())).toBe(0);
  });

  it("returns 0 when posts exist but no matching campaign config", () => {
    const posts = [makePost("acct1", 50_000)];
    expect(calcDashboardEarnings(posts, new Map())).toBe(0);
  });

  // ── Standalone posts ──────────────────────────────────────────────────────

  it("pays base pay for a standalone post above 0 min views", () => {
    const posts = [makePost("acct1", 100_000)];
    const config = makeConfig({ paymentPerVideo: 30 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(30);
  });

  it("withholds base pay when standalone post is below basePayMinViews", () => {
    const posts = [makePost("acct1", 500)];
    const config = makeConfig({ paymentPerVideo: 30, basePayMinViews: 1_000 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(0);
  });

  it("applies bonus tier in REPLACE mode (max of base and bonus)", () => {
    const posts = [makePost("acct1", 15_000)];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "REPLACE",
    });
    // bonus=50 > base=20 → pay=50
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(50);
  });

  it("applies bonus tier in ADD mode (base + bonus)", () => {
    const posts = [makePost("acct1", 15_000)];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "ADD",
    });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(70);
  });

  it("picks highest matching bonus tier for a standalone post", () => {
    const posts = [makePost("acct1", 120_000)];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [
        { views: 1_000, bonus: 10 },
        { views: 10_000, bonus: 50 },
        { views: 100_000, bonus: 200 },
      ],
      viewBonusMode: "REPLACE",
    });
    // 120k ≥ 100k → bonus=200, max(20, 200) = 200
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(200);
  });

  it("sums earnings across multiple standalone posts", () => {
    const posts = [makePost("acct1", 50_000), makePost("acct1", 50_000)];
    const config = makeConfig({ paymentPerVideo: 25 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(50);
  });

  // ── Grouped (unified video) posts ─────────────────────────────────────────

  it("deduplicates grouped posts — counts the group once, uses MAX view count", () => {
    // IG: 80k views, TikTok: 120k views — same unified video.
    // Expected: one payment based on 120k (the max).
    const posts = [
      makePost("acct-ig", 80_000, "uv1"),
      makePost("acct-tiktok", 120_000, "uv1"),
    ];
    const igConfig = makeConfig({ paymentPerVideo: 25 });
    const tiktokConfig = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([
      ["acct-ig", igConfig],
      ["acct-tiktok", tiktokConfig],
    ]);
    // Group pays ONCE using the first-seen account's config (acct-ig here).
    // basePay = 25 (no tiers, no min).
    expect(calcDashboardEarnings(posts, map)).toBe(25);
  });

  it("uses MAX view count in the group for bonus tier selection", () => {
    // IG: 8k, TikTok: 12k — 12k should hit the 10k bonus tier.
    const posts = [
      makePost("acct-ig", 8_000, "uv2"),
      makePost("acct-tiktok", 12_000, "uv2"),
    ];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "REPLACE",
    });
    // First-seen account is acct-ig → its config has the 10k tier.
    // bestViews=12k ≥ 10k → bonus=50 > base=20 → pay=50.
    const map = new Map([["acct-ig", config], ["acct-tiktok", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(50);
  });

  it("handles multiple unified video groups independently", () => {
    // uv1: IG 50k, TikTok 40k → max=50k → base pay $25
    // uv2: IG 10k              → base pay $25
    // total = $50
    const posts = [
      makePost("acct-ig", 50_000, "uv1"),
      makePost("acct-tiktok", 40_000, "uv1"),
      makePost("acct-ig", 10_000, "uv2"),
    ];
    const config = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([["acct-ig", config], ["acct-tiktok", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(50);
  });

  it("mixes grouped and standalone posts correctly", () => {
    // Grouped: uv1 posts → $25
    // Standalone: 1 post → $25
    // total = $50
    const posts = [
      makePost("acct1", 30_000, "uv1"),
      makePost("acct2", 20_000, "uv1"),
      makePost("acct1", 10_000), // standalone
    ];
    const config = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([["acct1", config], ["acct2", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(50);
  });

  it("skips grouped posts whose first account has no campaign config", () => {
    // acct-unknown has no entry in the map → group is skipped.
    const posts = [
      makePost("acct-unknown", 100_000, "uv1"),
      makePost("acct1", 80_000, "uv1"),
    ];
    // acct-unknown is first-seen → config lookup fails → skipped entirely.
    const config = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([["acct1", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(0);
  });

  it("first-seen account within a group determines config (O(n) correctness)", () => {
    // Group uv1 has two posts.  The first account seen determines the config.
    // Account A: $10/video.  Account B: $100/video.
    // If A is first-seen → $10.  If B is first-seen → $100.
    // Posts are ordered A then B here, so we expect $10.
    const posts = [
      makePost("acct-A", 50_000, "uv1"),
      makePost("acct-B", 60_000, "uv1"),
    ];
    const configA = makeConfig({ paymentPerVideo: 10 });
    const configB = makeConfig({ paymentPerVideo: 100 });
    const map = new Map([["acct-A", configA], ["acct-B", configB]]);
    expect(calcDashboardEarnings(posts, map)).toBe(10);
  });
});

// ── calcDashboardEarningsWithOverrides ───────────────────────────────────────

function makeOverridePost(
  connectedAccountId: string,
  viewCount: number,
  opts: { uvId?: string; override?: number | null } = {},
): PlatformPostSlimWithOverride {
  return {
    viewCount,
    connectedAccountId,
    manualEarningsOverride: opts.override ?? null,
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
  };
}

describe("calcDashboardEarningsWithOverrides", () => {
  it("matches calcDashboardEarnings when there are no overrides", () => {
    const posts = [
      makeOverridePost("acct1", 1000),
      makeOverridePost("acct1", 2000, { uvId: "uv1" }),
      makeOverridePost("acct1", 5000, { uvId: "uv1" }),
    ];
    const map = new Map([["acct1", makeConfig({ paymentPerVideo: 25 })]]);
    // 1 standalone + 1 de-duped unified video = 2 videos × $25 = $50.
    expect(calcDashboardEarningsWithOverrides(posts, map)).toBe(50);
  });

  it("pays a standalone override OVERRIDE-FIRST, bypassing base/min/bonus", () => {
    const posts = [
      // Below the min-views floor (would be $0 base) but overridden to $99.
      makeOverridePost("acct1", 5, { override: 99 }),
      // Plain post → $40 base.
      makeOverridePost("acct1", 1000),
    ];
    const map = new Map([
      ["acct1", makeConfig({ paymentPerVideo: 40, basePayMinViews: 100 })],
    ]);
    expect(calcDashboardEarningsWithOverrides(posts, map)).toBe(139);
  });

  it("pays an overridden UnifiedVideo group its override ONCE (any row's override wins)", () => {
    const posts = [
      // Override only on the non-winning row — still wins for the group.
      makeOverridePost("acct1", 1000, { uvId: "uv1", override: 77 }),
      makeOverridePost("acct1", 5000, { uvId: "uv1" }),
    ];
    const map = new Map([["acct1", makeConfig({ paymentPerVideo: 25 })]]);
    expect(calcDashboardEarningsWithOverrides(posts, map)).toBe(77);
  });

  it("mixes overridden and base-rate videos correctly", () => {
    const posts = [
      makeOverridePost("acct1", 1000, { override: 100 }), // override $100
      makeOverridePost("acct1", 2000), // base $25
      makeOverridePost("acct1", 9000, { uvId: "uv2" }), // base $25 (deduped)
      makeOverridePost("acct1", 3000, { uvId: "uv2" }),
    ];
    const map = new Map([["acct1", makeConfig({ paymentPerVideo: 25 })]]);
    // 100 (override) + 25 (standalone) + 25 (unified video once) = 150.
    expect(calcDashboardEarningsWithOverrides(posts, map)).toBe(150);
  });

  it("treats a zero override as a real override (not a missing one)", () => {
    const posts = [makeOverridePost("acct1", 9999, { override: 0 })];
    const map = new Map([["acct1", makeConfig({ paymentPerVideo: 50 })]]);
    // override 0 → paid $0, NOT the $50 base rate.
    expect(calcDashboardEarningsWithOverrides(posts, map)).toBe(0);
  });
});

describe("calcDashboardEarnings — CPM component", () => {
  it("CPM-only campaign pays per view block", () => {
    const posts = [makePost("acct1", 50_000)];
    const config = makeConfig({
      paymentPerVideo: 0,
      cpmRate: 2,
      cpmViewUnit: 1000,
    });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(100);
  });

  it("base + CPM + bonus: REPLACE replaces BASE only, CPM rides on top", () => {
    const posts = [makePost("acct1", 120_000)];
    const config = makeConfig({
      paymentPerVideo: 25,
      viewBonuses: [{ views: 100_000, bonus: 100 }],
      viewBonusMode: "REPLACE",
      cpmRate: 2,
      cpmViewUnit: 1000,
    });
    // max(25, 100) + 240 = 340
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(340);
  });

  it("CPM uses the MAX views of a cross-platform group (dedup), not the sum", () => {
    const posts = [
      makePost("acct1", 30_000, "uv1"),
      makePost("acct1", 50_000, "uv1"),
    ];
    const config = makeConfig({ paymentPerVideo: 0, cpmRate: 2, cpmViewUnit: 1000 });
    // 50k (max) × $2/1k = 100 — not 160 on the 80k sum.
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(100);
  });

  it("CPM respects the cap and view unit ≠ 1000", () => {
    const posts = [makePost("acct1", 700_000)];
    const config = makeConfig({
      paymentPerVideo: 0,
      cpmRate: 0.2,
      cpmViewUnit: 100,
      cpmCapViews: 500_000,
    });
    // 500k capped × $0.20/100 = $1000.
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(1000);
  });

  it("no float drift on $2 × 333,333 views", () => {
    const posts = [makePost("acct1", 333_333)];
    const config = makeConfig({ paymentPerVideo: 0, cpmRate: 2, cpmViewUnit: 1000 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(666.67);
  });

  it("configs without cpm fields keep their exact pre-CPM numbers", () => {
    const posts = [makePost("acct1", 100_000)];
    const config = makeConfig({ paymentPerVideo: 30 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(30);
  });
});

// ── Snapshot-aware creator-dashboard total (Codex MEDIUM + Bugbot, PR #280) ──

describe("calcSnapshotDashboardEarnings", () => {
  function makeScope(
    campaignId: string,
    fallback: Partial<CampaignRateScope["fallback"]> = {},
  ): CampaignRateScope {
    return {
      campaignId,
      fallback: {
        paymentPerVideo: 0,
        basePayMinViews: 0,
        viewBonuses: [],
        viewBonusMode: "REPLACE",
        cpmRatePerUnit: null,
        cpmViewUnit: 1000,
        cpmCapViews: null,
        cpmTiers: [],
        cpmMode: "ADD",
        cpmMinViews: null,
        tierEvaluationMode: "PER_VIDEO",
        ...fallback,
      },
    };
  }

  function makeSnapshotPost(
    over: Partial<SnapshotPostRow> = {},
  ): SnapshotPostRow {
    return {
      id: "p0",
      viewCount: 0,
      connectedAccountId: "acct1",
      postedAt: new Date("2026-05-01T00:00:00Z"),
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      manualEarningsOverride: null,
      unifiedVideoLink: null,
      paymentPerVideoSnapshot: null,
      basePayMinViewsSnapshot: 0,
      viewBonusesSnapshot: null,
      viewBonusModeSnapshot: "REPLACE",
      cpmRateSnapshot: null,
      cpmViewUnitSnapshot: 1000,
      cpmCapViewsSnapshot: null,
      cpmTiersSnapshot: null,
      cpmModeSnapshot: "ADD",
      cpmMinViewsSnapshot: null,
      tierEvaluationModeSnapshot: "PER_VIDEO",
      ...over,
    };
  }

  it("returns 0 when no posts", () => {
    expect(calcSnapshotDashboardEarnings([], new Map())).toBe(0);
  });

  it("SNAPSHOT WINS: a campaign rate edit never reprices a snapshotted row", () => {
    // The post was snapshotted at $5/video; the campaign NOW pays $100.
    const posts = [
      makeSnapshotPost({
        viewCount: 10_000,
        paymentPerVideoSnapshot: new Prisma.Decimal(5),
      }),
    ];
    const scopes = new Map([
      ["acct1", makeScope("camp1", { paymentPerVideo: 100 })],
    ]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(5);
  });

  it("falls back to the campaign's CURRENT rate only for legacy no-snapshot rows", () => {
    const posts = [makeSnapshotPost({ viewCount: 10_000 })];
    const scopes = new Map([
      ["acct1", makeScope("camp1", { paymentPerVideo: 20 })],
    ]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(20);
  });

  it("manualEarningsOverride wins for its video (no base / CPM on it)", () => {
    const posts = [
      makeSnapshotPost({
        viewCount: 50_000,
        paymentPerVideoSnapshot: new Prisma.Decimal(10),
        cpmRateSnapshot: new Prisma.Decimal(2),
        manualEarningsOverride: new Prisma.Decimal(75),
      }),
    ];
    const scopes = new Map([["acct1", makeScope("camp1")]]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(75);
  });

  it("the view bonus is ONE aggregate per campaign on summed views — never per video", () => {
    const snapshot = {
      paymentPerVideoSnapshot: new Prisma.Decimal(10),
      viewBonusesSnapshot: [{ views: 1000, bonus: 50 }] as unknown as Prisma.JsonValue,
    };
    const posts = [
      makeSnapshotPost({ viewCount: 2000, ...snapshot }),
      makeSnapshotPost({ viewCount: 3000, ...snapshot }),
    ];
    const scopes = new Map([["acct1", makeScope("camp1")]]);
    // REPLACE: max(baseSum 20, ONE bonus 50) = 50 — NOT max(10,50) × 2 = 100.
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(50);
  });

  it("an explicit-empty bonus snapshot ([]) stays disabled — no live-rate fallback", () => {
    const posts = [
      makeSnapshotPost({
        viewCount: 200_000,
        viewBonusesSnapshot: [] as unknown as Prisma.JsonValue,
      }),
    ];
    // The campaign CURRENTLY has a bonus table — must not resurrect.
    const scopes = new Map([
      ["acct1", makeScope("camp1", { viewBonuses: [{ views: 1000, bonus: 100 }] })],
    ]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(0);
  });

  it("TIERS-ONLY CPM campaign (null flat rate) computes CPM via the fallback", () => {
    // Bugbot (PR #280): a deal with marginal CPM tiers but no flat cpmRate
    // must still produce earnings. Legacy row (no snapshot) → campaign rate.
    const posts = [makeSnapshotPost({ viewCount: 3000 })];
    const scopes = new Map([
      [
        "acct1",
        makeScope("camp1", { cpmTiers: [{ views: 1000, ratePerUnit: 2 }] }),
      ],
    ]);
    // Marginal: (3000 − 1000) × $2 / 1000 = $4.
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(4);
  });

  it("cross-platform (UnifiedVideo) groups pay ONCE on the best platform", () => {
    const posts = [
      makeSnapshotPost({
        viewCount: 30_000,
        connectedAccountId: "acct1",
        paymentPerVideoSnapshot: new Prisma.Decimal(10),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      }),
      makeSnapshotPost({
        viewCount: 50_000,
        connectedAccountId: "acct2",
        paymentPerVideoSnapshot: new Prisma.Decimal(10),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      }),
    ];
    const scopes = new Map([
      ["acct1", makeScope("camp1")],
      ["acct2", makeScope("camp1")],
    ]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(10);
  });

  it("excluded rows pay nothing and their views don't feed the bonus aggregate", () => {
    const snapshot = {
      paymentPerVideoSnapshot: new Prisma.Decimal(10),
      viewBonusesSnapshot: [{ views: 100_000, bonus: 500 }] as unknown as Prisma.JsonValue,
    };
    const posts = [
      makeSnapshotPost({ viewCount: 90_000, ...snapshot }),
      makeSnapshotPost({
        viewCount: 90_000,
        excludeFromEarnings: true,
        ...snapshot,
      }),
    ];
    const scopes = new Map([["acct1", makeScope("camp1")]]);
    // Only the non-excluded 90k counts → tier (100k) NOT reached → base 10.
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(10);
  });

  // ── C5: exclusion composes at the GROUP level, exactly like the ledger ────
  //
  // /api/finances (route.ts) and lib/pay-cycle-service both compose
  // `posts.some(p => p.excludeFromEarnings || p.markedIrrelevantAt != null)`
  // over the FULL UnifiedVideo group. This function used to test only
  // `excludeFromEarnings`, and its callers pre-filtered BOTH flags out of the
  // Prisma `where` — so a PARTIALLY flagged group arrived here looking clean
  // and paid full price on the dashboard while the ledger paid $0. Production
  // had exactly this: two 3-member groups, one member markedIrrelevantAt,
  // $20/group snapshot — $40 of dashboard money that no pay cycle would ever
  // pay.

  it("C5: ONE markedIrrelevantAt member zeroes the WHOLE cross-platform group", () => {
    const posts = [
      makeSnapshotPost({
        id: "p1",
        viewCount: 30_000,
        connectedAccountId: "acct1",
        paymentPerVideoSnapshot: new Prisma.Decimal(20),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      }),
      makeSnapshotPost({
        id: "p2",
        viewCount: 50_000,
        connectedAccountId: "acct2",
        paymentPerVideoSnapshot: new Prisma.Decimal(20),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      }),
      makeSnapshotPost({
        id: "p3",
        viewCount: 10_000,
        connectedAccountId: "acct1",
        paymentPerVideoSnapshot: new Prisma.Decimal(20),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
        // The brand disowned this platform copy. The GROUP pays $0.
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ];
    const scopes = new Map([
      ["acct1", makeScope("camp1")],
      ["acct2", makeScope("camp1")],
    ]);
    // Before the fix this returned 20 (the flag was never consulted) while
    // /api/finances and the pay cycle returned 0 for the same group.
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(0);
  });

  it("C5: markedIrrelevantAt on a STANDALONE row pays $0 and drops out of the bonus aggregate", () => {
    const snapshot = {
      paymentPerVideoSnapshot: new Prisma.Decimal(10),
      viewBonusesSnapshot: [
        { views: 100_000, bonus: 500 },
      ] as unknown as Prisma.JsonValue,
    };
    const posts = [
      makeSnapshotPost({ id: "p1", viewCount: 90_000, ...snapshot }),
      makeSnapshotPost({
        id: "p2",
        viewCount: 90_000,
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
        ...snapshot,
      }),
    ];
    const scopes = new Map([["acct1", makeScope("camp1")]]);
    // Byte-identical to the excludeFromEarnings case above: only the clean 90k
    // counts, the 100k tier is not reached, base $10. This is what lets the
    // callers stop pre-filtering — carrying the flagged row costs nothing.
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(10);
  });

  it("C5: a clean group still pays in full (the fix does not over-zero)", () => {
    const posts = [
      makeSnapshotPost({
        id: "p1",
        viewCount: 30_000,
        connectedAccountId: "acct1",
        paymentPerVideoSnapshot: new Prisma.Decimal(20),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      }),
      makeSnapshotPost({
        id: "p2",
        viewCount: 50_000,
        connectedAccountId: "acct2",
        paymentPerVideoSnapshot: new Prisma.Decimal(20),
        unifiedVideoLink: { unifiedVideoId: "uv1" },
      }),
    ];
    const scopes = new Map([
      ["acct1", makeScope("camp1")],
      ["acct2", makeScope("camp1")],
    ]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(20);
  });

  it("bonuses aggregate PER CAMPAIGN, not across campaigns", () => {
    const snapshot = {
      paymentPerVideoSnapshot: new Prisma.Decimal(0),
      viewBonusesSnapshot: [{ views: 100_000, bonus: 50 }] as unknown as Prisma.JsonValue,
    };
    const posts = [
      makeSnapshotPost({ viewCount: 60_000, connectedAccountId: "acct1", ...snapshot }),
      makeSnapshotPost({ viewCount: 60_000, connectedAccountId: "acct2", ...snapshot }),
    ];
    // Same tier table but DIFFERENT campaigns: 60k + 60k never crosses the
    // 100k tier within either campaign → $0. (One campaign would pay $50.)
    const scopes = new Map([
      ["acct1", makeScope("camp1")],
      ["acct2", makeScope("camp2")],
    ]);
    expect(calcSnapshotDashboardEarnings(posts, scopes)).toBe(0);
  });
});

// ── cpmMode REPLACE lane composition (Bugbot, PR #341) ──────────────────────
//
// REPLACE is non-additive: composing max(base, cpm) PER VIDEO then summing
// inflates the total (sum of maxes >= max of sums) and disagrees with
// computeAggregatePay. calcDashboardEarnings composes each (config × account)
// deal's lane SUMS once. Fixture: $25 base/video, CPM $10 per 1k, REPLACE —
// 100-view video (base-dominant) + 10k-view video (cpm-dominant):
// lane sums base 50 / cpm 101 → max = 101 (the per-video bug paid 125).

describe("calcDashboardEarnings · cpmMode REPLACE composes on lane SUMS", () => {
  const replaceConfig = makeConfig({
    cpmRate: 10,
    cpmViewUnit: 1000,
    cpmMode: "REPLACE",
  });

  it("a two-video REPLACE deal pays max(baseSum, cpmSum), not the sum of per-video maxes", () => {
    const posts = [makePost("acct1", 100), makePost("acct1", 10_000)];
    const map = new Map([["acct1", replaceConfig]]);
    expect(calcDashboardEarnings(posts, map)).toBe(101);
  });

  it("ADD mode is composition-order invariant (lanes simply sum)", () => {
    const addConfig = makeConfig({
      cpmRate: 10,
      cpmViewUnit: 1000,
      cpmMode: "ADD",
    });
    const posts = [makePost("acct1", 100), makePost("acct1", 10_000)];
    const map = new Map([["acct1", addConfig]]);
    expect(calcDashboardEarnings(posts, map)).toBe(151);
  });

  it("deals on different accounts compose independently", () => {
    // acct1: base 25 vs cpm 1 → 25; acct2: base 25 vs cpm 100 → 100.
    const posts = [makePost("acct1", 100), makePost("acct2", 10_000)];
    const map = new Map([
      ["acct1", replaceConfig],
      ["acct2", replaceConfig],
    ]);
    expect(calcDashboardEarnings(posts, map)).toBe(125);
  });

  it("override-first still bypasses the lanes entirely", () => {
    const posts: PlatformPostSlimWithOverride[] = [
      { ...makePost("acct1", 100), manualEarningsOverride: 7 },
      { ...makePost("acct1", 10_000), manualEarningsOverride: null },
    ];
    const map = new Map([["acct1", replaceConfig]]);
    // 7 (override) + max(base 25, cpm 100) = 107.
    expect(calcDashboardEarningsWithOverrides(posts, map)).toBe(107);
  });
});
