/**
 * Tests for the override-ATTRIBUTION additions to lib/video-earnings:
 *
 *  - computeStandardVideoOwnPayCents — the STANDARD own-pay (base + CPM, no
 *    override, no bonus) in whole cents, the "$orig" a brand override captures.
 *    It must be the STANDARD amount, structurally never the override, and $0
 *    for excluded videos.
 *  - buildVideoEarningsBreakdown — the per-video payload must expose the
 *    override attribution (source / originalCents / reason) pulled from the
 *    override-carrying row, and fall back to null for legacy (unattributed)
 *    overrides. The overridden pay AMOUNT is unchanged (attribution is
 *    display-only).
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  buildVideoEarningsBreakdown,
  computeStandardVideoOwnPayCents,
  type VideoEarningsCampaign,
  type VideoEarningsPostRow,
} from "@/lib/video-earnings";

const campaign: VideoEarningsCampaign = {
  paymentPerVideo: new Prisma.Decimal(25),
  basePayMinViews: 1000,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  cpmMinViews: null,
};

function row(over: Partial<VideoEarningsPostRow> = {}): VideoEarningsPostRow {
  return {
    id: "pp-1",
    platform: "INSTAGRAM",
    viewCount: 5_000,
    mediaUrl: null,
    postedAt: new Date("2026-06-01T00:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    manualEarningsOverride: null,
    overrideSource: null,
    overrideOriginalCents: null,
    overrideReason: null,
    // Snapshot rate: $25 base once past 1,000 views, no CPM.
    paymentPerVideoSnapshot: new Prisma.Decimal(25),
    basePayMinViewsSnapshot: 1_000,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1_000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    // Required by VideoEarningsPostRow since #836 (tier-evaluation-mode).
    tierEvaluationModeSnapshot: "PER_VIDEO",
    unifiedVideoLink: null,
    ...over,
  };
}

describe("computeStandardVideoOwnPayCents", () => {
  it("returns the gated base pay in whole cents ($25 → 2500)", () => {
    expect(computeStandardVideoOwnPayCents(campaign, [row()])).toBe(2_500);
  });

  it("is $0 (0 cents) when the video is below the base-pay minimum", () => {
    // 900 < 1,000-view gate → base pay does not unlock.
    expect(
      computeStandardVideoOwnPayCents(campaign, [row({ viewCount: 900 })]),
    ).toBe(0);
  });

  it("adds the CPM lane on top of base pay (ADD mode)", () => {
    // $2 per 1,000 views on 5,000 views = $10 CPM; + $25 base = $35 → 3500.
    const cpmRow = row({
      cpmRateSnapshot: new Prisma.Decimal(2),
      cpmViewUnitSnapshot: 1_000,
    });
    expect(computeStandardVideoOwnPayCents(campaign, [cpmRow])).toBe(3_500);
  });

  it("uses the BEST (most-viewed) platform row of a cross-platform group", () => {
    const uv = { unifiedVideoId: "uv-1" };
    const small = row({ id: "a", viewCount: 800, unifiedVideoLink: uv });
    const big = row({ id: "b", viewCount: 9_000, unifiedVideoLink: uv });
    // Best row (9,000) clears the gate → $25 base.
    expect(computeStandardVideoOwnPayCents(campaign, [small, big])).toBe(2_500);
  });

  it("is $0 for an excluded / marked-irrelevant video", () => {
    expect(
      computeStandardVideoOwnPayCents(campaign, [row({ excludeFromEarnings: true })]),
    ).toBe(0);
    expect(
      computeStandardVideoOwnPayCents(campaign, [
        row({ markedIrrelevantAt: new Date("2026-06-02T00:00:00Z") }),
      ]),
    ).toBe(0);
  });

  it("ignores any manual override — it is the STANDARD, not the overridden, amount", () => {
    // Even with a $999 override present on the row, the STANDARD own-pay is the
    // rate-derived $25 (2500c). This is the anti-regression the mutation-smoke
    // check targets: capturing the override instead of the standard would make
    // "$orig → $new" show "$999 → $999".
    const overridden = row({ manualEarningsOverride: new Prisma.Decimal(999) });
    expect(computeStandardVideoOwnPayCents(campaign, [overridden])).toBe(2_500);
  });

  it("returns 0 for an empty group", () => {
    expect(computeStandardVideoOwnPayCents(campaign, [])).toBe(0);
  });
});

describe("buildVideoEarningsBreakdown — override attribution passthrough", () => {
  it("exposes BRAND attribution (source / originalCents / reason) from the override row", () => {
    const r = row({
      manualEarningsOverride: new Prisma.Decimal(40),
      overrideSource: "BRAND",
      overrideOriginalCents: 2_500,
      overrideReason: "Bonus for great engagement",
    });
    const out = buildVideoEarningsBreakdown(campaign, [r]);
    expect(out.videos).toHaveLength(1);
    const v = out.videos[0];
    expect(v.hasOverride).toBe(true);
    expect(v.overrideSource).toBe("BRAND");
    expect(v.overrideOriginalCents).toBe(2_500);
    expect(v.overrideReason).toBe("Bonus for great engagement");
    // Attribution is DISPLAY-ONLY: the paid amount is exactly the override.
    expect(v.attributedTotal).toBe(40);
    expect(out.totalEarnings).toBe(40);
  });

  it("marks a creator SELF override without any brand attribution", () => {
    const r = row({
      manualEarningsOverride: new Prisma.Decimal(30),
      overrideSource: "SELF",
      overrideOriginalCents: null,
      overrideReason: null,
    });
    const v = buildVideoEarningsBreakdown(campaign, [r]).videos[0];
    expect(v.hasOverride).toBe(true);
    expect(v.overrideSource).toBe("SELF");
    expect(v.overrideOriginalCents).toBeNull();
    expect(v.overrideReason).toBeNull();
  });

  it("legacy override (null source) still flags hasOverride but no attribution (Custom fallback)", () => {
    // A pre-attribution override: amount set, but overrideSource absent. Must
    // not crash and must fall back to null source (the UI shows bare 'Custom').
    const r = row({
      manualEarningsOverride: new Prisma.Decimal(50),
      overrideSource: undefined,
      overrideOriginalCents: undefined,
      overrideReason: undefined,
    });
    const v = buildVideoEarningsBreakdown(campaign, [r]).videos[0];
    expect(v.hasOverride).toBe(true);
    expect(v.overrideSource).toBeNull();
    expect(v.overrideOriginalCents).toBeNull();
    expect(v.overrideReason).toBeNull();
    expect(v.attributedTotal).toBe(50);
  });

  it("carries no attribution on a non-overridden video", () => {
    const v = buildVideoEarningsBreakdown(campaign, [row()]).videos[0];
    expect(v.hasOverride).toBe(false);
    expect(v.overrideSource).toBeNull();
    expect(v.overrideOriginalCents).toBeNull();
    expect(v.overrideReason).toBeNull();
  });
});

describe("buildVideoEarningsBreakdown — deterministic BRAND-preferred group resolution (F2)", () => {
  // A matched cross-platform video whose two rows carry DIFFERENT overrides: a
  // creator SELF override ($5) and the brand's BRAND override ($42.50). The BRAND
  // decision must win regardless of ROW ORDER (was first-non-null before F2), so
  // the brand ledger AND the live pay-cycle preview never surface the creator's
  // rival amount. The SELF row is even chronologically LATER — source, not
  // recency, decides.
  const uv = { unifiedVideoId: "uv-1" };
  const selfRow = row({
    id: "a",
    unifiedVideoLink: uv,
    manualEarningsOverride: new Prisma.Decimal(5),
    overrideSource: "SELF",
    postedAt: new Date("2026-06-02T00:00:00Z"),
  });
  const brandRow = row({
    id: "b",
    unifiedVideoLink: uv,
    manualEarningsOverride: new Prisma.Decimal(42.5),
    overrideSource: "BRAND",
    overrideOriginalCents: 2_500,
    overrideReason: "brand deal",
    postedAt: new Date("2026-06-01T00:00:00Z"),
  });

  it("prefers the BRAND override over a SELF sibling — SELF listed FIRST", () => {
    const out = buildVideoEarningsBreakdown(campaign, [selfRow, brandRow]);
    expect(out.videos).toHaveLength(1);
    const v = out.videos[0];
    expect(v.overrideSource).toBe("BRAND");
    expect(v.overrideReason).toBe("brand deal");
    expect(v.attributedTotal).toBe(42.5);
    expect(out.totalEarnings).toBe(42.5);
  });

  it("prefers the BRAND override over a SELF sibling — BRAND listed FIRST (order-independent)", () => {
    const v = buildVideoEarningsBreakdown(campaign, [brandRow, selfRow]).videos[0];
    expect(v.overrideSource).toBe("BRAND");
    expect(v.attributedTotal).toBe(42.5);
  });
});
