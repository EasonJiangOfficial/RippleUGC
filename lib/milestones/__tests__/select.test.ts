/**
 * Pure milestone-selection tests: highest-tier pick, already-emailed skip,
 * exact tier boundaries (4,999 vs 5,000), multi-tier jumps, the defensive
 * per-run cap (highest tiers win; overflow reported), and the per-creator
 * per-run cap (2026-06-11 incident).
 */
import { describe, it, expect } from "vitest";
import {
  MILESTONE_TIERS,
  MILESTONE_EMAILS_PER_CREATOR_CAP,
  highestTierReached,
  newlyCrossedTier,
  selectMilestoneSends,
  type MilestonePostRow,
} from "@/lib/milestones/select";

function post(
  id: string,
  viewCount: number,
  milestoneEmailedViews: number | null = null,
  // Each post defaults to its OWN creator so run-cap tests stay isolated
  // from the per-creator cap; per-creator tests pass an explicit userId.
  userId: string = `creator-of-${id}`,
): MilestonePostRow {
  return { id, viewCount, milestoneEmailedViews, userId };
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

describe("selectMilestoneSends · per-creator cap", () => {
  it("pins the default per-creator cap at 3", () => {
    expect(MILESTONE_EMAILS_PER_CREATOR_CAP).toBe(3);
  });

  it("caps one creator at 3 sends, highest tiers first, overflow 1", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("a", 5_500, null, "alice"),
        post("b", 1_200_000, null, "alice"),
        post("c", 120_000, null, "alice"),
        post("d", 12_000, null, "alice"),
      ],
      50,
    );
    // 4 qualifying posts → the 3 HIGHEST tiers win; the 5k drop defers.
    expect(selected).toEqual([
      { id: "b", tier: 1_000_000 },
      { id: "c", tier: 100_000 },
      { id: "d", tier: 10_000 },
    ]);
    expect(overflow).toBe(1);
  });

  it("caps each creator independently", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("a1", 1_100_000, null, "alice"),
        post("a2", 550_000, null, "alice"),
        post("a3", 120_000, null, "alice"),
        post("a4", 60_000, null, "alice"), // alice's 4th — dropped
        post("b1", 12_000, null, "bob"),
        post("b2", 5_500, null, "bob"),
      ],
      50,
    );
    expect(selected).toEqual([
      { id: "a1", tier: 1_000_000 },
      { id: "a2", tier: 500_000 },
      { id: "a3", tier: 100_000 },
      { id: "b1", tier: 10_000 },
      { id: "b2", tier: 5_000 },
    ]);
    expect(overflow).toBe(1);
  });

  it("a capped creator's drop frees the run-cap slot for the next creator", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("a1", 1_100_000, null, "alice"),
        post("a2", 550_000, null, "alice"),
        post("a3", 120_000, null, "alice"),
        post("a4", 60_000, null, "alice"), // per-creator drop
        post("b1", 5_500, null, "bob"), // lower tier, still selected
      ],
      4, // run cap of 4 — alice's drop must not waste the 4th slot
    );
    expect(selected).toEqual([
      { id: "a1", tier: 1_000_000 },
      { id: "a2", tier: 500_000 },
      { id: "a3", tier: 100_000 },
      { id: "b1", tier: 5_000 },
    ]);
    expect(overflow).toBe(1);
  });

  it("per-creator drops count toward overflow even under the run cap", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("a1", 60_000, null, "alice"),
        post("a2", 60_001, null, "alice"),
        post("a3", 60_002, null, "alice"),
        post("a4", 60_003, null, "alice"),
        post("a5", 60_004, null, "alice"),
      ],
      50, // run cap nowhere near reached
    );
    expect(selected).toHaveLength(3);
    expect(overflow).toBe(2);
  });

  it("respects an explicit perCreatorCap argument", () => {
    const { selected, overflow } = selectMilestoneSends(
      [
        post("a1", 1_100_000, null, "alice"),
        post("a2", 550_000, null, "alice"),
        post("a3", 120_000, null, "alice"),
      ],
      50,
      1,
    );
    expect(selected).toEqual([{ id: "a1", tier: 1_000_000 }]);
    expect(overflow).toBe(2);
  });

  it("is deterministic: same input always yields the same selection", () => {
    const posts = [
      post("a1", 60_000, null, "alice"),
      post("a2", 60_000, null, "alice"),
      post("a3", 60_000, null, "alice"),
      post("a4", 60_000, null, "alice"),
      post("b1", 60_000, null, "bob"),
    ];
    const first = selectMilestoneSends(posts, 50);
    const second = selectMilestoneSends(posts, 50);
    expect(second).toEqual(first);
    // Tier ties keep scan order, so alice's first three posts win her slots.
    expect(first.selected.map((s) => s.id)).toEqual([
      "a1",
      "a2",
      "a3",
      "b1",
    ]);
  });
});
