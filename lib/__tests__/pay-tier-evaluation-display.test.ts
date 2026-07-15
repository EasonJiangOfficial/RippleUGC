/**
 * Display/attribution tests for COMBINED tier modes (feat/tier-evaluation-mode,
 * fix round).
 *
 * The MONEY PAID is the single combined CPM total (computeAggregatePay). This
 * suite pins the DISPLAY invariant the feature exists to protect: per-video
 * breakdown rows must sum EXACTLY to the header total, so a brand/creator never
 * sees rows that don't add up.
 *
 *   Σ row.cpmPay        == cpm.amount        (the CPM line reconciles)
 *   Σ row.attributedTotal == totalEarnings   (rows reconcile to the total)
 *
 * Worked schedule: $5/1k up to 500k, then $8/1k above.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { distributeCombinedCpm } from "@/lib/pay-cpm";
import {
  buildVideoEarningsBreakdown,
  type VideoEarningsCampaign,
  type VideoEarningsPostRow,
} from "@/lib/video-earnings";
import { alignRevenueWithAggregate } from "@/app/api/posts/[id]/route";

const n = (d: Prisma.Decimal) => d.toNumber();

// ─── distributeCombinedCpm (exact largest-remainder) ────────────────────────
describe("distributeCombinedCpm", () => {
  const sum = (xs: Prisma.Decimal[]) =>
    xs.reduce((a, b) => a + b.toNumber(), 0);

  it("splits by view share and sums EXACTLY to the total (500k/200k of $4,100)", () => {
    const parts = distributeCombinedCpm([500_000, 200_000], new Prisma.Decimal(4100));
    expect(parts.map(n)).toEqual([2928.57, 1171.43]);
    expect(sum(parts)).toBe(4100);
  });

  it("3-way split that does NOT divide evenly still sums EXACTLY (remainder distributed)", () => {
    const parts = distributeCombinedCpm(
      [100_000, 200_000, 400_000],
      new Prisma.Decimal(4100),
    );
    expect(sum(parts)).toBe(4100); // 585.71 + 1171.43 + 2342.86
    expect(parts.map(n)).toEqual([585.71, 1171.43, 2342.86]);
  });

  it("a 0-view contributor gets $0 and the rest still sum exactly", () => {
    const parts = distributeCombinedCpm([0, 700_000], new Prisma.Decimal(4100));
    expect(n(parts[0])).toBe(0);
    expect(sum(parts)).toBe(4100);
  });

  it("degenerate inputs: empty → [], all-zero views → all $0, non-positive total → all $0", () => {
    expect(distributeCombinedCpm([], new Prisma.Decimal(4100))).toEqual([]);
    expect(distributeCombinedCpm([0, 0], new Prisma.Decimal(4100)).map(n)).toEqual([0, 0]);
    expect(distributeCombinedCpm([1, 2], new Prisma.Decimal(0)).map(n)).toEqual([0, 0]);
  });

  it("property: an odd total over three equal shares still sums exactly", () => {
    const parts = distributeCombinedCpm([1, 1, 1], new Prisma.Decimal(10.01));
    expect(sum(parts)).toBeCloseTo(10.01, 10);
    // 1001 cents / 3 = 333,334,334 → remainder distributed deterministically.
    const cents = parts.map((p) => Math.round(p.toNumber() * 100));
    expect(cents.reduce((a, b) => a + b, 0)).toBe(1001);
  });
});

// ─── buildVideoEarningsBreakdown reconciliation ─────────────────────────────
function campaign(mode: string, over: Partial<VideoEarningsCampaign> = {}): VideoEarningsCampaign {
  return {
    paymentPerVideo: null, // isolate the CPM lane
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: new Prisma.Decimal(5),
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: [{ views: 500_000, ratePerUnit: 8 }] as unknown as Prisma.JsonValue,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: mode,
    ...over,
  };
}

// A PlatformPost row synced under a campaign in `mode`: it snapshots the
// tier-evaluation MODE (so F2 pins it to that mode, exactly like a real synced
// row), while the CPM rate/schedule fall back to the campaign (one place).
function post(
  id: string,
  viewCount: number,
  mode = "PER_VIDEO",
  over: Partial<VideoEarningsPostRow> = {},
): VideoEarningsPostRow {
  return {
    id,
    platform: "TIKTOK",
    viewCount,
    mediaUrl: null,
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
    tierEvaluationModeSnapshot: mode,
    ...over,
  };
}

const sumCpm = (b: ReturnType<typeof buildVideoEarningsBreakdown>) =>
  b.videos.reduce((a, v) => a + v.cpmPay, 0);
const sumAttributed = (b: ReturnType<typeof buildVideoEarningsBreakdown>) =>
  b.videos.reduce((a, v) => a + v.attributedTotal, 0);

describe("buildVideoEarningsBreakdown — COMBINED display reconciliation", () => {
  it("COMBINED_BRACKETED: rows sum EXACTLY to the combined header (500k/200k → $4,100)", () => {
    const b = buildVideoEarningsBreakdown(campaign("COMBINED_BRACKETED"), [
      post("a", 500_000, "COMBINED_BRACKETED"),
      post("b", 200_000, "COMBINED_BRACKETED"),
    ]);
    expect(b.cpm.amount).toBe(4100);
    expect(b.totalEarnings).toBe(4100);
    // Rows were re-attributed by view share (NOT the per-video 2500/1000).
    expect(b.videos.map((v) => v.cpmPay).sort((x, y) => x - y)).toEqual([1171.43, 2928.57]);
    expect(sumCpm(b)).toBe(4100);
    expect(sumAttributed(b)).toBe(4100);
  });

  it("COMBINED_FLAT: rows sum EXACTLY (500k/200k → $5,600)", () => {
    const b = buildVideoEarningsBreakdown(campaign("COMBINED_FLAT"), [
      post("a", 500_000, "COMBINED_FLAT"),
      post("b", 200_000, "COMBINED_FLAT"),
    ]);
    expect(b.cpm.amount).toBe(5600);
    expect(sumCpm(b)).toBe(5600);
    expect(sumAttributed(b)).toBe(5600);
    expect(b.videos.map((v) => v.cpmPay).sort((x, y) => x - y)).toEqual([1600, 4000]);
  });

  it("3-video uneven split reconciles exactly (100k/200k/400k → $4,100)", () => {
    const b = buildVideoEarningsBreakdown(campaign("COMBINED_BRACKETED"), [
      post("a", 100_000, "COMBINED_BRACKETED"),
      post("b", 200_000, "COMBINED_BRACKETED"),
      post("c", 400_000, "COMBINED_BRACKETED"),
    ]);
    expect(b.cpm.amount).toBe(4100);
    expect(sumCpm(b)).toBe(4100);
    expect(sumAttributed(b)).toBe(4100);
  });

  it("one excluded + one overridden video: they get NO CPM share, invariant still exact", () => {
    const b = buildVideoEarningsBreakdown(campaign("COMBINED_BRACKETED"), [
      post("a", 300_000, "COMBINED_BRACKETED"),
      post("b", 400_000, "COMBINED_BRACKETED"),
      post("c", 900_000, "COMBINED_BRACKETED", { excludeFromEarnings: true }),
      post("d", 600_000, "COMBINED_BRACKETED", {
        manualEarningsOverride: new Prisma.Decimal(50),
      }),
    ]);
    // Cumulative CPM walk sees ONLY 300k + 400k = 700k → $4,100.
    expect(b.cpm.amount).toBe(4100);
    expect(sumCpm(b)).toBe(4100); // excluded + override contribute $0 cpm
    // total = combined CPM $4,100 + the $50 override.
    expect(b.totalEarnings).toBe(4150);
    expect(sumAttributed(b)).toBe(4150);
    const excluded = b.videos.find((v) => v.excluded);
    const overridden = b.videos.find((v) => v.hasOverride);
    expect(excluded?.cpmPay).toBe(0);
    expect(overridden?.cpmPay).toBe(0);
    expect(overridden?.attributedTotal).toBe(50);
  });

  it("PER_VIDEO: display is UNCHANGED — per-video CPM (500k/200k → 2500/1000), header $3,500", () => {
    const b = buildVideoEarningsBreakdown(campaign("PER_VIDEO"), [
      post("a", 500_000),
      post("b", 200_000),
    ]);
    expect(b.cpm.amount).toBe(3500);
    expect(b.videos.map((v) => v.cpmPay).sort((x, y) => x - y)).toEqual([1000, 2500]);
    expect(sumCpm(b)).toBe(3500);
    expect(sumAttributed(b)).toBe(3500);
  });
});

// ─── alignRevenueWithAggregate ADD path under COMBINED (standalone per-post) ──
function payRow(
  id: string,
  viewCount: number,
  mode = "PER_VIDEO",
  over: Record<string, unknown> = {},
) {
  return {
    id,
    viewCount,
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
    tierEvaluationModeSnapshot: mode,
    ...over,
  };
}

const payFallback = (mode: string) => ({
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: new Prisma.Decimal(5),
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: [{ views: 500_000, ratePerUnit: 8 }],
  cpmMode: "ADD",
  cpmMinViews: null,
  tierEvaluationMode: mode,
});

const NO_PAY = { base: 0, bonus: 0, cpm: 0, total: 0, isManualOverride: false };

describe("alignRevenueWithAggregate — COMBINED ADD path (per-post display)", () => {
  it("attributes each post its VIEW-SHARE of the combined total, not its per-video CPM", () => {
    const rows = [
      payRow("a", 500_000, "COMBINED_BRACKETED"),
      payRow("b", 200_000, "COMBINED_BRACKETED"),
    ] as never[];
    // Combined BRACKETED total = $4,100. Post A's share = 500k/700k × 4100.
    const a = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      payFallback("COMBINED_BRACKETED") as never,
      NO_PAY,
    );
    expect(a.cpm).toBe(2928.57); // NOT the per-video $2,500
    expect(a.total).toBe(2928.57);
    const b = alignRevenueWithAggregate(
      rows,
      new Set(["b"]),
      payFallback("COMBINED_BRACKETED") as never,
      NO_PAY,
    );
    expect(b.cpm).toBe(1171.43); // NOT the per-video $1,000
    // The two per-post shares reconcile to the combined total.
    expect(a.cpm + b.cpm).toBe(4100);
  });

  it("PER_VIDEO ADD path is unchanged: each post shows its OWN CPM", () => {
    const rows = [payRow("a", 500_000), payRow("b", 200_000)] as never[];
    const a = alignRevenueWithAggregate(rows, new Set(["a"]), payFallback("PER_VIDEO") as never, NO_PAY);
    expect(a.cpm).toBe(2500); // per-video
  });

  it("EXCLUDES a marked-irrelevant sibling from the combined CPM set (F6)", () => {
    // Two 400k videos; sibling b is marked irrelevant (brand disowned it).
    const rows = [
      payRow("a", 400_000, "COMBINED_BRACKETED"),
      payRow("b", 400_000, "COMBINED_BRACKETED", {
        markedIrrelevantAt: new Date("2026-05-01T00:00:00Z"),
      }),
    ] as never[];
    // Canonical eligible set = ONLY the 400k that isn't irrelevant → BRACKETED
    // $2,000. If the irrelevant sibling leaked in, the set is 800k → $4,900 and
    // a's displayed share would be $2,450.
    const a = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      payFallback("COMBINED_BRACKETED") as never,
      NO_PAY,
    );
    expect(a.cpm).toBe(2000);
    expect(a.total).toBe(2000);
  });
});

// ─── distributeCombinedCpm non-finite guard (F7) ────────────────────────────
describe("distributeCombinedCpm — non-finite / negative inputs (F7)", () => {
  it("treats Infinity as a $0 share (never NaN), remaining views take the whole total", () => {
    const parts = distributeCombinedCpm([Infinity, 10], new Prisma.Decimal(10.01));
    expect(parts.map(n)).toEqual([0, 10.01]);
    expect(parts.every((p) => Number.isFinite(p.toNumber()))).toBe(true);
  });

  it("treats negative and NaN views as $0 shares; the finite view takes the total", () => {
    const parts = distributeCombinedCpm([-5, NaN, 100], new Prisma.Decimal(4100));
    expect(parts.map(n)).toEqual([0, 0, 4100]);
  });

  it("all-non-finite views → all $0 (no NaN leak)", () => {
    const parts = distributeCombinedCpm([Infinity, NaN, -1], new Prisma.Decimal(4100));
    expect(parts.map(n)).toEqual([0, 0, 0]);
  });
});
