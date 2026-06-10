/**
 * Pure milestone-selection tests: highest-tier pick, already-emailed skip,
 * exact tier boundaries (4,999 vs 5,000), multi-tier jumps, and the
 * defensive per-run cap (highest tiers win; overflow reported).
 */
import { describe, it, expect } from "vitest";
import {
  MILESTONE_TIERS,
  highestTierReached,
  newlyCrossedTier,
  selectMilestoneSends,
  type MilestonePostRow,
} from "@/lib/milestones/select";

function post(
  id: string,
  viewCount: number,
  milestoneEmailedViews: number | null = null,
): MilestonePostRow {
  return { id, viewCount, milestoneEmailedViews };
}

describe("MILESTONE_TIERS", () => {
  it("is the owner's six tiers, ascending", () => {
    expect([...MILESTONE_TIERS]).toEqual([
      5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000,
    ]);
  });
});

describe("highestTierReached", () => {
  it("returns null below the first tier (exact boundary 4,999)", () => {
    expect(highestTierReached(0)).toBeNull();
    expect(highestTierReached(4_999)).toBeNull();
  });

  it("crosses tiers at exact boundaries (5,000 counts)", () => {
    expect(highestTierReached(5_000)).toBe(5_000);
    expect(highestTierReached(10_000)).toBe(10_000);
    expect(highestTierReached(1_000_000)).toBe(1_000_000);
  });

  it("picks the HIGHEST tier at/below the view count", () => {
    expect(highestTierReached(9_999)).toBe(5_000);
    expect(highestTierReached(60_000)).toBe(50_000);
    expect(highestTierReached(499_999)).toBe(100_000);
    expect(highestTierReached(2_345_678)).toBe(1_000_000);
  });
});

describe("newlyCrossedTier", () => {
  it("never-emailed post crossing several tiers gets ONE highest tier", () => {
    // The spec example: a post jumping 3k → 60k gets one 50k email, not three.
    expect(newlyCrossedTier(60_000, null)).toBe(50_000);
  });

  it("skips when the highest reached tier was already emailed", () => {
    expect(newlyCrossedTier(60_000, 50_000)).toBeNull();
    expect(newlyCrossedTier(5_000, 5_000)).toBeNull();
    expect(newlyCrossedTier(1_500_000, 1_000_000)).toBeNull();
  });

  it("fires again only when a HIGHER tier is newly reached", () => {
    expect(newlyCrossedTier(12_000, 5_000)).toBe(10_000);
    expect(newlyCrossedTier(49_999, 10_000)).toBeNull();
    expect(newlyCrossedTier(50_000, 10_000)).toBe(50_000);
  });

  it("returns null below the first tier regardless of emailed state", () => {
    expect(newlyCrossedTier(4_999, null)).toBeNull();
  });
});

describe("selectMilestoneSends", () => {
  it("keeps only posts with a newly-crossed tier", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("a", 60_000), // 50k — qualifies
        post("b", 4_999), // below first tier
        post("c", 60_000, 50_000), // already emailed
        post("d", 5_000), // exact boundary — qualifies
      ],
      10,
    );
    expect(selected).toEqual([
      { id: "a", tier: 50_000 },
      { id: "d", tier: 5_000 },
    ]);
    expect(overflow).toBe(0);
  });

  it("caps the run and reports overflow, highest tiers first", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("small-1", 5_500),
        post("big", 1_200_000),
        post("small-2", 6_000),
        post("mid", 120_000),
      ],
      2,
    );
    // The 1M and 100k congrats are never dropped in favor of 5k ones.
    expect(selected).toEqual([
      { id: "big", tier: 1_000_000 },
      { id: "mid", tier: 100_000 },
    ]);
    expect(overflow).toBe(2);
  });

  it("breaks tier ties by input (scan) order, deterministically", () => {
    const { selected } = selectMilestoneSends(
      [post("first", 5_000), post("second", 5_100)],
      1,
    );
    expect(selected).toEqual([{ id: "first", tier: 5_000 }]);
  });

  it("handles an empty input and a zero cap", () => {
    expect(selectMilestoneSends([], 200)).toEqual({
      selected: [],
      overflow: 0,
    });
    expect(selectMilestoneSends([post("a", 9_000)], 0)).toEqual({
      selected: [],
      overflow: 1,
    });
  });
});
