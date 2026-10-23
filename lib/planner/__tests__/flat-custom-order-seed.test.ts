/**
 * Regression test for the FLAT-view custom-order seed.
 *
 * THE BUG THIS PINS: in the flat (default) Planner, merely GRABBING a row —
 * before any drop — visibly scrambled the list. `buildCustomOrderSeed` stamps
 * each deal group INDEPENDENTLY, so two groups both received
 * `(n-i)*10000`. That is fine in the grouped view, where only within-section
 * order is ever compared, but the flat view sorts GLOBALLY by `sortOrder DESC`,
 * so the colliding ranks tied and interleaved:
 *
 *   displayed      B3 B2 B1 A3 A2 A1
 *   after grab     A3 B3 A2 B2 A1 B1   ← the scramble
 *
 * `buildFlatCustomOrderSeed` lays down ONE global descending run instead, so
 * `sortOrder DESC` reproduces the display exactly.
 */
import { describe, it, expect } from "vitest";
import {
  buildCustomOrderSeed,
  buildFlatCustomOrderSeed,
} from "@/lib/planner/sort-order";

const never = () => false;

/** Two campaigns interleaved in one phase — exactly the reported shape. */
const displayed = [
  {
    phase: "NOT_STARTED" as const,
    brandGroups: [
      {
        posts: [
          { id: "B3", campaignId: "B" },
          { id: "B2", campaignId: "B" },
          { id: "B1", campaignId: "B" },
          { id: "A3", campaignId: "A" },
          { id: "A2", campaignId: "A" },
          { id: "A1", campaignId: "A" },
        ],
      },
    ],
  },
];

const displayOrder = ["B3", "B2", "B1", "A3", "A2", "A1"];

/** What the flat view actually renders: global sortOrder DESC. */
function globalOrder(byId: Map<string, number>): string[] {
  return [...byId.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

describe("buildFlatCustomOrderSeed", () => {
  it("reproduces the on-screen order under a GLOBAL sortOrder DESC", () => {
    const { byId } = buildFlatCustomOrderSeed(displayed, never);
    expect(globalOrder(byId)).toEqual(displayOrder);
  });

  it("assigns strictly decreasing, collision-free ranks across campaigns", () => {
    const { byId } = buildFlatCustomOrderSeed(displayed, never);
    const ranks = displayOrder.map((id) => byId.get(id)!);
    expect(new Set(ranks).size).toBe(ranks.length);
    for (let i = 1; i < ranks.length; i++) {
      expect(ranks[i]).toBeLessThan(ranks[i - 1]);
    }
  });

  it("seeds EVERY row, including one alone in its campaign", () => {
    // The grouped seed skips sections with <2 rows. In the flat view that row
    // is still globally comparable, so a stale server sortOrder would fling it
    // to an arbitrary slot.
    const withLoner = [
      {
        phase: "NOT_STARTED" as const,
        brandGroups: [
          {
            posts: [
              { id: "A2", campaignId: "A" },
              { id: "SOLO", campaignId: "C" },
              { id: "A1", campaignId: "A" },
            ],
          },
        ],
      },
    ];
    const { byId } = buildFlatCustomOrderSeed(withLoner, never);
    expect(byId.has("SOLO")).toBe(true);
    expect(globalOrder(byId)).toEqual(["A2", "SOLO", "A1"]);
  });

  it("still hands persistence per-section rows in DESCENDING order", () => {
    // A globally descending run is also descending within any subset, which is
    // what lets the existing per-section persistence keep working unchanged.
    const { sections } = buildFlatCustomOrderSeed(displayed, never);
    expect(sections.length).toBeGreaterThan(0);
    for (const s of sections) {
      const ranks = s.rows.map((r) => r.sortOrder);
      for (let i = 1; i < ranks.length; i++) {
        expect(ranks[i]).toBeLessThan(ranks[i - 1]);
      }
    }
  });

  it("skips placeholder rows", () => {
    const { byId } = buildFlatCustomOrderSeed(displayed, (id) => id === "B2");
    expect(byId.has("B2")).toBe(false);
    expect(globalOrder(byId)).toEqual(["B3", "B1", "A3", "A2", "A1"]);
  });

  it("DOCUMENTS why the grouped seed cannot be used here", () => {
    // Not a style assertion — this is the collision that produced the
    // scramble, kept so nobody 'simplifies' the two seeds back into one.
    // Since 2026-10-23 the grouped seed lays one run per DEAL GROUP, so two
    // deals of one brand no longer collide; two deal groups still do, and the
    // flat view compares them globally.
    const twoGroups = [
      {
        phase: "NOT_STARTED" as const,
        brandGroups: [
          { posts: displayed[0].brandGroups[0].posts.slice(0, 3) },
          { posts: displayed[0].brandGroups[0].posts.slice(3) },
        ],
      },
    ];
    const { byId } = buildCustomOrderSeed(twoGroups, never);
    expect(byId.get("A3")).toBe(byId.get("B3"));
    expect(globalOrder(byId)).not.toEqual(displayOrder);
  });
});
