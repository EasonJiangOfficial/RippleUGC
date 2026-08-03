/**
 * Stack 2 — Campaign.viewAggregationMode (HIGHEST | COMBINED).
 *
 * HIGHEST (default) = today's best-platform-max collapse, byte-identical.
 * COMBINED = a cross-platform video group's views SUM into its payable count.
 * Exact-dollar mutation pins across the shared helper and the consumer sites
 * that are pure enough to drive directly (campaign-earnings calcPay,
 * dashboard-earnings calcSnapshotDashboardEarnings, posts/[id]
 * alignRevenueWithAggregate). The pay-cycle site is pinned in
 * lib/__tests__/pay-cycle-stack2-retainer.test.ts with the mocked-prisma
 * harness.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  resolveViewAggregationMode,
  groupPayViews,
} from "@/lib/pay-aggregate";
import { calcPay } from "@/lib/campaign-earnings";
import {
  calcSnapshotDashboardEarnings,
  type CampaignRateScope,
} from "@/lib/dashboard-earnings";
import { alignRevenueWithAggregate } from "@/app/api/posts/[id]/route";

describe("resolveViewAggregationMode", () => {
  it("defaults to HIGHEST for null/undefined/absent/unknown values", () => {
    expect(resolveViewAggregationMode(null)).toBe("HIGHEST");
    expect(resolveViewAggregationMode(undefined)).toBe("HIGHEST");
    expect(resolveViewAggregationMode({})).toBe("HIGHEST");
    expect(resolveViewAggregationMode({ viewAggregationMode: null })).toBe(
      "HIGHEST",
    );
    expect(
      resolveViewAggregationMode({ viewAggregationMode: "GARBAGE" }),
    ).toBe("HIGHEST");
  });

  it("returns COMBINED only for the exact enum value", () => {
    expect(
      resolveViewAggregationMode({ viewAggregationMode: "COMBINED" }),
    ).toBe("COMBINED");
    expect(
      resolveViewAggregationMode({ viewAggregationMode: "HIGHEST" }),
    ).toBe("HIGHEST");
  });
});

describe("groupPayViews", () => {
  it("HIGHEST takes the max; COMBINED sums", () => {
    expect(groupPayViews([600, 600], "HIGHEST")).toBe(600);
    expect(groupPayViews([600, 600], "COMBINED")).toBe(1200);
    expect(groupPayViews([100, 900, 50], "HIGHEST")).toBe(900);
    expect(groupPayViews([100, 900, 50], "COMBINED")).toBe(1050);
  });

  it("single-platform groups are identical in both modes", () => {
    expect(groupPayViews([1500], "HIGHEST")).toBe(1500);
    expect(groupPayViews([1500], "COMBINED")).toBe(1500);
  });

  it("empty input is 0 in both modes", () => {
    expect(groupPayViews([], "HIGHEST")).toBe(0);
    expect(groupPayViews([], "COMBINED")).toBe(0);
  });
});

describe("campaign-earnings calcPay — viewAggregationMode", () => {
  // Base $10 gated at 1000 views + a $20 tier at 1000 views (ADD).
  const tiers = [{ views: 1000, bonus: 20 }];

  it("exact dollars: 600+600 pays $0 under HIGHEST, $30 under COMBINED", () => {
    const highest = calcPay([600, 600], 10, tiers, "ADD", 1000, undefined, {
      viewAggregationMode: "HIGHEST",
    });
    expect(highest.pay).toBe(0);

    const combined = calcPay([600, 600], 10, tiers, "ADD", 1000, undefined, {
      viewAggregationMode: "COMBINED",
    });
    expect(combined.pay).toBe(30);
  });

  it("single-platform videos are byte-identical across modes", () => {
    const highest = calcPay([1500], 10, tiers, "ADD", 1000, undefined, {
      viewAggregationMode: "HIGHEST",
    });
    const combined = calcPay([1500], 10, tiers, "ADD", 1000, undefined, {
      viewAggregationMode: "COMBINED",
    });
    expect(highest.pay).toBe(30);
    expect(combined.pay).toBe(30);
  });

  it("omitting the option keeps today's HIGHEST behavior (regression pin)", () => {
    expect(calcPay([600, 600], 10, tiers, "ADD", 1000).pay).toBe(0);
  });
});

describe("dashboard-earnings calcSnapshotDashboardEarnings — viewAggregationMode", () => {
  function post(id: string, viewCount: number, uvid: string | null) {
    return {
      id,
      connectedAccountId: "acct-1",
      viewCount,
      postedAt: new Date("2026-07-01"),
      excludeFromEarnings: false,
      markedIrrelevantAt: null as Date | null,
      manualEarningsOverride: null,
      unifiedVideoLink: uvid ? { unifiedVideoId: uvid } : null,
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
    };
  }

  function scope(mode: string | null): Map<string, CampaignRateScope> {
    return new Map([
      [
        "acct-1",
        {
          campaignId: "camp-1",
          viewAggregationMode: mode,
          fallback: {
            paymentPerVideo: 10,
            basePayMinViews: 1000,
            viewBonuses: [],
            viewBonusMode: "REPLACE",
            cpmRatePerUnit: null,
            cpmViewUnit: 1000,
            cpmCapViews: null,
            cpmTiers: [],
            cpmMode: "ADD",
            cpmMinViews: null,
            tierEvaluationMode: "PER_VIDEO",
          },
        },
      ],
    ]);
  }

  it("exact dollars: 600+600 unified group pays $0 HIGHEST, $10 COMBINED", () => {
    const posts = [post("p1", 600, "u1"), post("p2", 600, "u1")];
    expect(calcSnapshotDashboardEarnings(posts, scope("HIGHEST"))).toBe(0);
    expect(calcSnapshotDashboardEarnings(posts, scope("COMBINED"))).toBe(10);
    // null mode = today's behavior (regression pin).
    expect(calcSnapshotDashboardEarnings(posts, scope(null))).toBe(0);
  });

  it("single-platform video is byte-identical across modes", () => {
    const posts = [post("p1", 1500, null)];
    expect(calcSnapshotDashboardEarnings(posts, scope("HIGHEST"))).toBe(10);
    expect(calcSnapshotDashboardEarnings(posts, scope("COMBINED"))).toBe(10);
  });
});

describe("posts/[id] alignRevenueWithAggregate — viewAggregationMode", () => {
  function row(id: string, viewCount: number, uvid: string | null) {
    return {
      id,
      viewCount,
      postedAt: new Date("2026-07-01"),
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      manualEarningsOverride: null as Prisma.Decimal | null,
      unifiedVideoLink: uvid ? { unifiedVideoId: uvid } : null,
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
    };
  }

  function campaign(mode: string) {
    return {
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: [{ views: 1000, bonus: 20 }],
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
      tierEvaluationMode: "PER_VIDEO",
      viewAggregationMode: mode,
    };
  }

  const zero = { base: 0, bonus: 0, cpm: 0, total: 0, isManualOverride: false };

  it("exact dollars: a 600+600 unified group misses a 1000-view bonus under HIGHEST, earns $20 under COMBINED", () => {
    const rows = [row("a", 600, "u1"), row("b", 600, "u1")];
    const thisGroup = new Set(["a", "b"]);

    const highest = alignRevenueWithAggregate(
      rows,
      thisGroup,
      campaign("HIGHEST"),
      zero,
    );
    expect(highest.total).toBe(0);

    const combined = alignRevenueWithAggregate(
      rows,
      thisGroup,
      campaign("COMBINED"),
      zero,
    );
    expect(combined.total).toBe(20);
    expect(combined.bonus).toBe(20);
  });

  it("single-platform group is byte-identical across modes", () => {
    const rows = [row("a", 1500, null)];
    const thisGroup = new Set(["a"]);
    const highest = alignRevenueWithAggregate(
      rows,
      thisGroup,
      campaign("HIGHEST"),
      zero,
    );
    const combined = alignRevenueWithAggregate(
      rows,
      thisGroup,
      campaign("COMBINED"),
      zero,
    );
    expect(highest.total).toBe(20);
    expect(combined.total).toBe(20);
  });
});
