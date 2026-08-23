/**
 * Admin → Stats → Brands: the rule that replaced the wall of identical chips.
 *
 * Owner, 2026-08-20: "this section of the admin panel makes no sense". The tab
 * rendered every UGC Deal of every brand as a chip. Deal names repeat verbatim
 * inside a brand, so production showed 47 chips all reading "Creator Catalyst
 * UGC Program (0)". This pins the rule that stops that returning.
 */
import { describe, it, expect } from "vitest";
import {
  rankBrandsByActivity,
  LIVE_DEAL_CHIPS,
  type BrandWithDeals,
} from "@/lib/admin/brand-deal-summary";

const brand = (
  id: string,
  name: string,
  deals: [string, number][],
): BrandWithDeals => ({
  id,
  brandName: name,
  email: `${id}@example.com`,
  campaignCount: deals.length,
  campaigns: deals.map(([n, postCount], i) => ({ id: `${id}-${i}`, name: n, postCount })),
});

describe("rankBrandsByActivity", () => {
  it("renders NO chips for a brand whose deals are all at zero posts", () => {
    // The real Creator Catalyst row: 47 deals, one repeated name, all empty.
    const deals: [string, number][] = Array.from({ length: 47 }, () => [
      "Creator Catalyst UGC Program",
      0,
    ]);
    const [row] = rankBrandsByActivity([brand("cc", "Creator Catalyst", deals)]);
    expect(row.live).toHaveLength(0);
    expect(row.idle).toBe(47);
    expect(row.totalPosts).toBe(0);
  });

  it("keeps only the busiest deals, biggest first, and folds the rest into idle", () => {
    // The real Axle Platform row: a few live deals among many empty ones.
    const deals: [string, number][] = [
      ["Axle Platform", 0],
      ["Axle Platform", 55],
      ["Axle Platform", 0],
      ["Axle Platform", 35],
      ["Axle Platform", 12],
      ...Array.from({ length: 13 }, () => ["Axle Platform", 0] as [string, number]),
    ];
    const [row] = rankBrandsByActivity([brand("ax", "Axle Platform", deals)]);
    expect(row.live.map((c) => c.postCount)).toEqual([55, 35, 12]);
    expect(row.idle).toBe(deals.length - 3);
    expect(row.totalPosts).toBe(102);
  });

  it(`never renders more than ${LIVE_DEAL_CHIPS} chips, however busy the brand`, () => {
    const deals: [string, number][] = Array.from({ length: 60 }, (_, i) => [
      `Deal ${i}`,
      i + 1,
    ]);
    const [row] = rankBrandsByActivity([brand("big", "Busy", deals)]);
    expect(row.live).toHaveLength(LIVE_DEAL_CHIPS);
    // The overflow is counted, not dropped: 60 deals, 5 shown, 55 accounted for.
    expect(row.live.length + row.idle).toBe(60);
  });

  it("surfaces brands with activity above brands without", () => {
    const ranked = rankBrandsByActivity([
      brand("quiet", "Quiet Co", [["A", 0], ["B", 0]]),
      brand("busy", "Busy Co", [["C", 9]]),
    ]);
    expect(ranked.map((r) => r.brand.id)).toEqual(["busy", "quiet"]);
  });

  it("gives a brand with no deals at all an empty chip row, not a phantom one", () => {
    const [row] = rankBrandsByActivity([brand("ripple", "Ripple", [])]);
    expect(row.live).toHaveLength(0);
    expect(row.idle).toBe(0);
  });
});
