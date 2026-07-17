/**
 * buildVideoEarningsBreakdown grouping delta under CP-B connected-component
 * identity (§3).
 *
 * The ledger now groups posts through lib/video-identity (shared with the pay
 * cycle). Two fixtures pin the exact behavior change:
 *
 *  1. SPLIT → UNIFIED: two posts with NO unifiedVideoId but the SAME
 *     scheduledPostId (a cross-platform video published through one scheduled
 *     post, not yet matched). Old keying (`u:<uvid> ?? s:<postId>`) keyed them on
 *     their DISTINCT post ids → two videos → base pay counted TWICE. Shared
 *     identity collapses them into ONE video paid once on its best platform.
 *     This is a grouping-delta / bug-FIX (money-adjacent display) and is
 *     enumerated in the CP-B report. It only activates when a caller SUPPLIES
 *     scheduledPostId — the two earnings routes select none today, so production
 *     output is unchanged until CP-C/CP-D wire the column in lockstep with close.
 *
 *  2. BYTE-IDENTICAL: the same posts with scheduledPostId omitted reproduce the
 *     pre-CP-B partition exactly (each unmatched post stands alone).
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  buildVideoEarningsBreakdown,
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
    tierEvaluationModeSnapshot: "PER_VIDEO",
    unifiedVideoLink: null,
    ...over,
  };
}

describe("buildVideoEarningsBreakdown — CP-B grouping delta", () => {
  it("SPLIT→UNIFIED: shared scheduledPostId collapses two unmatched posts into ONE paid video", () => {
    const breakdown = buildVideoEarningsBreakdown(campaign, [
      row({ id: "pp-1", platform: "INSTAGRAM", viewCount: 5_000, scheduledPostId: "sched-1" }),
      row({ id: "pp-2", platform: "TIKTOK", viewCount: 4_000, scheduledPostId: "sched-1" }),
    ]);
    // ONE video, two platforms, paid once on the best (IG, 5k views) platform.
    expect(breakdown.videos).toHaveLength(1);
    expect(breakdown.videos[0].platforms.map((p) => p.postId).sort()).toEqual([
      "pp-1",
      "pp-2",
    ]);
    expect(breakdown.videos[0].bestPlatform).toBe("INSTAGRAM");
    // Base pay counted ONCE ($25), not twice.
    expect(breakdown.totalEarnings).toBe(25);
    expect(breakdown.videos[0].totalPay).toBe(25);
  });

  it("BYTE-IDENTICAL: the SAME posts without scheduledPostId stay two separate videos", () => {
    const breakdown = buildVideoEarningsBreakdown(campaign, [
      row({ id: "pp-1", platform: "INSTAGRAM", viewCount: 5_000 }),
      row({ id: "pp-2", platform: "TIKTOK", viewCount: 4_000 }),
    ]);
    // TWO videos — each unmatched post stands alone, exactly like pre-CP-B.
    expect(breakdown.videos).toHaveLength(2);
    // Base pay counted for EACH ($25 + $25).
    expect(breakdown.totalEarnings).toBe(50);
    expect(breakdown.videos.map((v) => v.totalPay).sort()).toEqual([25, 25]);
  });

  it("unifiedVideoId still groups exactly as before (byte-identical for matched rows)", () => {
    const breakdown = buildVideoEarningsBreakdown(campaign, [
      row({
        id: "pp-1",
        platform: "INSTAGRAM",
        viewCount: 5_000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      row({
        id: "pp-2",
        platform: "TIKTOK",
        viewCount: 4_000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);
    expect(breakdown.videos).toHaveLength(1);
    expect(breakdown.videos[0].unifiedVideoId).toBe("uv-1");
    expect(breakdown.videos[0].earningId).toBe("uv-1");
    expect(breakdown.totalEarnings).toBe(25);
  });

  it("a scheduledPostId edge and a unifiedVideoId edge fuse transitively into one video", () => {
    // pp-1 matched to uv-1; pp-2 shares uv-1; pp-3 shares pp-2's scheduledPostId.
    const breakdown = buildVideoEarningsBreakdown(campaign, [
      row({
        id: "pp-1",
        platform: "INSTAGRAM",
        viewCount: 5_000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      row({
        id: "pp-2",
        platform: "TIKTOK",
        viewCount: 4_000,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
        scheduledPostId: "sched-9",
      }),
      row({
        id: "pp-3",
        platform: "YOUTUBE",
        viewCount: 3_000,
        scheduledPostId: "sched-9",
      }),
    ]);
    expect(breakdown.videos).toHaveLength(1);
    expect(breakdown.videos[0].platforms.map((p) => p.postId).sort()).toEqual([
      "pp-1",
      "pp-2",
      "pp-3",
    ]);
    expect(breakdown.totalEarnings).toBe(25);
  });
});
