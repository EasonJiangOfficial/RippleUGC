/**
 * Regression-pin: computeCycleSpend must equal a hand-computed sum through
 * the EXISTING campaign-earnings aggregation (calcPay + composeCampaignTotal
 * + viewsByPlatform — the same functions app/campaigns/[id]/page.tsx already
 * uses for "Total Earnings"). This module never re-implements pay math and
 * never touches the payout engine (lib/pay-cycle-service.ts, lib/payout/*) —
 * it only composes the existing, already-tested earnings functions.
 */
import { describe, it, expect } from "vitest";
import { computeCycleSpend } from "@/lib/alerts/budget-cap/spend";
import { calcPay, composeCampaignTotal, viewsByPlatform } from "@/lib/campaign-earnings";

describe("computeCycleSpend", () => {
  it("regression-pins one known sum computed independently through calcPay + composeCampaignTotal", () => {
    // Three videos, base pay $20/video, a 10k-view bonus tier of $15, ADD bonus mode, no CPM.
    const videos = [
      { posts: [{ platform: "TIKTOK", viewCount: 12_000 }] }, // crosses the 10k tier -> 20 + 15
      { posts: [{ platform: "INSTAGRAM", viewCount: 3_000 }] }, // under tier -> 20 only
      { posts: [{ platform: "TIKTOK", viewCount: 8_000 }, { platform: "INSTAGRAM", viewCount: 5_000 }] }, // best platform 8k, under tier -> 20 only
    ];
    const payPerVideo = 20;
    const tiers = [{ views: 10_000, bonus: 15 }];
    const bonusMode = "ADD" as const;
    const basePayMinViews = 0;
    const cpm = { cpmRate: null, cpmViewUnit: 1000, cpmCapViews: null, cpmTiers: [], cpmMode: "ADD" };

    // Independently hand-computed via the SAME existing functions, to prove
    // computeCycleSpend is a pure passthrough composition (not a reimplementation).
    const expectedRows = videos.map((v) =>
      calcPay(Object.values(viewsByPlatform(v.posts)), payPerVideo, tiers, bonusMode, basePayMinViews, cpm),
    );
    const expectedTotal = composeCampaignTotal(expectedRows, cpm.cpmMode);
    expect(expectedTotal).toBe(35 + 20 + 20); // pin: $75

    const actual = computeCycleSpend(
      videos.map((v) => ({ perPlatformViews: Object.values(viewsByPlatform(v.posts)) })),
      payPerVideo,
      tiers,
      bonusMode,
      basePayMinViews,
      cpm,
    );
    expect(actual).toBe(expectedTotal);
    expect(actual).toBe(75);
  });

  it("returns 0 for a campaign with no qualifying videos this cycle", () => {
    const actual = computeCycleSpend(
      [],
      20,
      [],
      "ADD",
      0,
      { cpmRate: null, cpmViewUnit: 1000, cpmCapViews: null, cpmTiers: [], cpmMode: "ADD" },
    );
    expect(actual).toBe(0);
  });

  it("composes cpmMode REPLACE the same way composeCampaignTotal does — max(lane sums), not sum(row maxes)", () => {
    const videos = [{ perPlatformViews: [50_000] }, { perPlatformViews: [50_000] }];
    const payPerVideo = 10; // base+bonus lane: 10/video * 2 = 20 total
    const cpm = { cpmRate: 5, cpmViewUnit: 1000, cpmCapViews: null, cpmTiers: [], cpmMode: "REPLACE" }; // cpm lane: 5*50 = 250/video * 2 = 500
    const actual = computeCycleSpend(videos, payPerVideo, [], "ADD", 0, cpm);
    // REPLACE composes ONCE across all videos: max(sum(baseBonus), sum(cpm)) = max(20, 500) = 500
    expect(actual).toBe(500);
  });
});
