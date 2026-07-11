/**
 * lib/ultra/revision-stats.ts — pure aggregation for the admin "Revision
 * iterations" rollup (owner directive 2026-07-10; amended same day — Ultra is
 * Ripple's own creator offer, not brand-exclusive, so byCreator INCLUDES
 * null-brandId brand-driven events).
 */
import { describe, it, expect } from "vitest";
import {
  buildByBrandRollup,
  buildByCreatorRollup,
  type RevisionEventRow,
} from "@/lib/ultra/revision-stats";

const D = (iso: string) => new Date(iso);

/** Two brands, one null-brandId (Ultra own-content) VA-driven event, and
 * CREATOR-source noise that must be excluded from BOTH rollups. */
function fixtureRows(): RevisionEventRow[] {
  return [
    // Brand A: 2 events on post-1 (same post → distinctPosts 1), 1 on post-2.
    { source: "VA_BRAND", brandId: "brand-A", creatorUserId: "creator-1", scheduledPostId: "post-1", createdAt: D("2026-07-01T00:00:00Z") },
    { source: "VA_BRAND", brandId: "brand-A", creatorUserId: "creator-1", scheduledPostId: "post-1", createdAt: D("2026-07-03T00:00:00Z") },
    { source: "BRAND_DIRECT", brandId: "brand-A", creatorUserId: "creator-2", scheduledPostId: "post-2", createdAt: D("2026-07-02T00:00:00Z") },
    // Brand B: 1 event.
    { source: "VA_BRAND", brandId: "brand-B", creatorUserId: "creator-3", scheduledPostId: "post-3", createdAt: D("2026-06-30T00:00:00Z") },
    // Null-brandId VA-driven event (Ultra creator's own-content post — owner
    // correction 2026-07-10): excluded from byBrand, INCLUDED in byCreator.
    { source: "VA_BRAND", brandId: null, creatorUserId: "creator-4", scheduledPostId: "post-4", createdAt: D("2026-07-05T00:00:00Z") },
    // CREATOR-source noise: must be excluded from BOTH rollups, even though it
    // shares a brand/creator with brand-driven rows above.
    { source: "CREATOR", brandId: "brand-A", creatorUserId: "creator-1", scheduledPostId: "post-1", createdAt: D("2026-07-04T00:00:00Z") },
    { source: "CREATOR", brandId: null, creatorUserId: "creator-4", scheduledPostId: "post-4", createdAt: D("2026-07-06T00:00:00Z") },
  ];
}

const BRAND_NAMES = new Map([
  ["brand-A", "Acme Cosmetics"],
  ["brand-B", "Widget Co"],
]);
const CREATOR_NAMES = new Map([
  ["creator-1", "Alex"],
  ["creator-2", "Bailey"],
  ["creator-3", "Casey"],
  ["creator-4", "Dana"],
]);

describe("buildByBrandRollup", () => {
  it("excludes null brandId and CREATOR-source events; computes exact totals/distinctPosts/avg/last", () => {
    const rows = buildByBrandRollup(fixtureRows(), BRAND_NAMES);

    // Sorted totalIterations DESC: brand-A (3) before brand-B (1).
    expect(rows).toEqual([
      {
        id: "brand-A",
        name: "Acme Cosmetics",
        totalIterations: 3, // 2 on post-1 + 1 on post-2 (CREATOR row excluded)
        distinctPosts: 2, // post-1, post-2
        avgIterationsPerPost: 1.5, // 3 / 2
        lastIterationAt: "2026-07-03T00:00:00.000Z",
      },
      {
        id: "brand-B",
        name: "Widget Co",
        totalIterations: 1,
        distinctPosts: 1,
        avgIterationsPerPost: 1,
        lastIterationAt: "2026-06-30T00:00:00.000Z",
      },
    ]);
    // Exactly the 2 brands surface — the null-brandId event contributes to
    // neither row (proven above by brand-A's total NOT including it).
    expect(rows).toHaveLength(2);
  });

  it("falls back to 'Unknown' when a brandId has no resolved name", () => {
    const rows = buildByBrandRollup(
      [{ source: "VA_BRAND", brandId: "ghost-brand", creatorUserId: "c1", scheduledPostId: "p1", createdAt: D("2026-07-01T00:00:00Z") }],
      new Map(),
    );
    expect(rows[0].name).toBe("Unknown");
  });

  it("empty input → empty array (friendly empty state, not an error)", () => {
    expect(buildByBrandRollup([], BRAND_NAMES)).toEqual([]);
  });
});

describe("buildByCreatorRollup", () => {
  it("INCLUDES null-brandId brand-driven events; excludes CREATOR-source events", () => {
    const rows = buildByCreatorRollup(fixtureRows(), CREATOR_NAMES);

    const byId = new Map(rows.map((r) => [r.id, r]));

    // creator-1: 2 brand-driven events on post-1 (the CREATOR-source row on the
    // SAME post/creator is excluded — proves the filter is per-row, not per-post).
    expect(byId.get("creator-1")).toEqual({
      id: "creator-1",
      name: "Alex",
      totalIterations: 2,
      distinctPosts: 1,
      avgIterationsPerPost: 2,
      lastIterationAt: "2026-07-03T00:00:00.000Z",
    });

    // creator-4: the null-brandId VA_BRAND event counts here (owner correction);
    // its sibling CREATOR-source event on the same post does NOT.
    expect(byId.get("creator-4")).toEqual({
      id: "creator-4",
      name: "Dana",
      totalIterations: 1,
      distinctPosts: 1,
      avgIterationsPerPost: 1,
      lastIterationAt: "2026-07-05T00:00:00.000Z",
    });

    expect(byId.get("creator-2")?.totalIterations).toBe(1);
    expect(byId.get("creator-3")?.totalIterations).toBe(1);
  });

  it("sorts totalIterations DESC", () => {
    const rows = buildByCreatorRollup(fixtureRows(), CREATOR_NAMES);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].totalIterations).toBeGreaterThanOrEqual(rows[i].totalIterations);
    }
  });

  it("empty input → empty array", () => {
    expect(buildByCreatorRollup([], CREATOR_NAMES)).toEqual([]);
  });
});
