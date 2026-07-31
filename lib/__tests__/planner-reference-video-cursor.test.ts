/**
 * Cursor edge-case tests for the planner reference-video UI.
 *
 * The backend's `listInspirationVideos` uses a 3-tuple cursor
 * (createdAt, id, type) to avoid ms-tie skips and cross-table dups
 * (see lib/__tests__/inspiration-videos-list.test.ts for the DB-side
 * semantics).
 *
 * On the UI side, the page-merge reducer is the last line of defence:
 * if the backend ever DID return overlapping pages (e.g. due to a
 * concurrent insert with the same ms timestamp + cuid collision, or
 * a network retry), the merger MUST NOT render duplicates. This file
 * exercises that property end-to-end against `mergeInspirationPages`.
 */
import { describe, it, expect } from "vitest";
import {
  mergeInspirationPages,
  keyForCard,
  type ReferenceVideoCard,
} from "@/lib/planner/reference-video";

function card(
  id: string,
  type: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO",
  createdAt: string,
): ReferenceVideoCard {
  return {
    id,
    type,
    title: `${type}:${id}`,
    thumbnailUrl: null,
    videoUrl: null,
    postUrl: null,
    platform: "tiktok",
    createdAt,
    viewCount: 0,
    likeCount: 0,
  };
}

describe("page merging — ms-tie cursor protection", () => {
  it("does not drop rows that share an exact createdAt but differ by id", () => {
    const sameTimestamp = "2026-05-01T00:00:00.000Z";
    const page1 = [
      card("a", "TREND_VIDEO", sameTimestamp),
      card("b", "TREND_VIDEO", sameTimestamp),
      card("c", "TREND_VIDEO", sameTimestamp),
    ];
    const page2 = [
      card("d", "TREND_VIDEO", sameTimestamp),
      card("e", "TREND_VIDEO", sameTimestamp),
    ];
    const merged = mergeInspirationPages(page1, page2);
    expect(merged.map((c) => c.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("does not drop a row in page2 just because it shares an id with a different-type row in page1", () => {
    // Even if both tables had a cuid collision, (type, id) differs.
    const trendDup = card("xyz", "TREND_VIDEO", "2026-05-01T00:00:00.000Z");
    const pcvDup = card("xyz", "PUBLIC_CREATOR_VIDEO", "2026-05-01T00:00:00.000Z");
    const merged = mergeInspirationPages([trendDup], [pcvDup]);
    expect(merged).toHaveLength(2);
    expect(merged.map(keyForCard)).toEqual([
      "TREND_VIDEO:xyz",
      "PUBLIC_CREATOR_VIDEO:xyz",
    ]);
  });

  it("drops a same-(type,id) row that appears in both pages (retry / re-render)", () => {
    const dup = card("a", "TREND_VIDEO", "2026-05-01T00:00:00.000Z");
    const page1 = [dup, card("b", "TREND_VIDEO", "2026-04-29T00:00:00.000Z")];
    const page2 = [
      // Same (type,id) as in page1 — should be de-duped.
      card("a", "TREND_VIDEO", "2026-05-01T00:00:00.000Z"),
      card("c", "TREND_VIDEO", "2026-04-28T00:00:00.000Z"),
    ];
    const merged = mergeInspirationPages(page1, page2);
    expect(merged.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("survives many sequential page merges without accumulating dups", () => {
    let acc: readonly ReferenceVideoCard[] = [];
    // Simulate 5 sequential page fetches with light overlap on the boundary.
    for (let p = 0; p < 5; p++) {
      const page: ReferenceVideoCard[] = [];
      for (let i = 0; i < 6; i++) {
        // p=0: ids 0..5; p=1: 5..10 (overlap with 5); p=2: 10..15 etc.
        const id = String(p * 5 + i);
        page.push(card(id, "TREND_VIDEO", `2026-05-${10 - p}T00:00:00.000Z`));
      }
      acc = mergeInspirationPages(acc, page);
    }
    const ids = acc.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length); // no dups
    // Should have 5*6 - 4 overlaps = 26 unique rows.
    expect(ids.length).toBe(26);
  });
});
