/**
 * Unit tests for the pure creator-share model (app/brand/dashboard/
 * creator-share-model.ts) — Top-10-plus-Others bucketing and the stable
 * per-creator color assignment shared by every donut card.
 *
 * Pinned:
 *  - bucketTopCreators: ≤10 positive entries → NO Others row; ranks 11+
 *    collapse into ONE trailing Others slice whose value sums the tail;
 *    zero/negative values are dropped; `total` = named slices + Others (the
 *    center readout always equals the legend sum); deterministic tie order.
 *  - buildCreatorColorMap: ranked by totalViews desc (videos desc, creatorId
 *    asc) over the palette; INSENSITIVE to input order (the cross-card
 *    stability mechanism); first 10 palette hues are pairwise distinct; the
 *    Others color is never a creator hue.
 */
import { describe, it, expect } from "vitest";
import {
  bucketTopCreators,
  buildCreatorColorMap,
  CREATOR_SHARE_PALETTE,
  OTHERS_COLOR,
  OTHERS_ID,
  TOP_CREATOR_LIMIT,
  type ShareEntry,
} from "@/app/brand/dashboard/creator-share-model";
import type { CreatorShareRollup } from "@/lib/community/dashboard-types";

function entry(creatorId: string, value: number, name?: string): ShareEntry {
  return { creatorId, name: name ?? creatorId.toUpperCase(), value };
}

function rollup(
  creatorId: string,
  totalViews: number,
  videos = 1,
): CreatorShareRollup {
  return {
    creatorId,
    name: creatorId.toUpperCase(),
    videos,
    totalViews,
    engagement: 0,
    viewsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
  };
}

describe("bucketTopCreators", () => {
  it("≤10 positive entries → all named, NO Others row", () => {
    const { slices, total } = bucketTopCreators([
      entry("a", 30),
      entry("b", 20),
      entry("c", 10),
    ]);
    expect(slices.map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(slices.some((s) => s.id === OTHERS_ID)).toBe(false);
    expect(total).toBe(60);
  });

  it("ranks 11+ collapse into one trailing Others slice summing the tail", () => {
    // 13 creators valued 130, 120, …, 10 — ranks 11–13 are 30 + 20 + 10.
    const entries = Array.from({ length: 13 }, (_, i) =>
      entry(`c${String(i).padStart(2, "0")}`, (13 - i) * 10),
    );
    const { slices, total } = bucketTopCreators(entries);
    expect(slices).toHaveLength(TOP_CREATOR_LIMIT + 1);
    const others = slices[slices.length - 1];
    expect(others.id).toBe(OTHERS_ID);
    expect(others.label).toBe("Others");
    expect(others.value).toBe(30 + 20 + 10);
    // Center total = named + Others = the full positive sum.
    expect(total).toBe(entries.reduce((s, e) => s + e.value, 0));
    // The 11th-ranked creator is NOT a named slice.
    expect(slices.some((s) => s.id === "c10")).toBe(false);
  });

  it("drops zero-valued entries (no invisible slices or zero legend rows)", () => {
    const { slices, total } = bucketTopCreators([
      entry("a", 5),
      entry("b", 0),
      entry("c", 0),
    ]);
    expect(slices.map((s) => s.id)).toEqual(["a"]);
    expect(total).toBe(5);
  });

  it("all-zero entries → empty bucket (callers render the empty state)", () => {
    const { slices, total } = bucketTopCreators([entry("a", 0)]);
    expect(slices).toEqual([]);
    expect(total).toBe(0);
  });

  it("ties rank by creatorId asc — deterministic across renders", () => {
    const a = bucketTopCreators([entry("z", 10), entry("a", 10), entry("m", 10)]);
    const b = bucketTopCreators([entry("m", 10), entry("z", 10), entry("a", 10)]);
    expect(a.slices.map((s) => s.id)).toEqual(["a", "m", "z"]);
    expect(b.slices.map((s) => s.id)).toEqual(a.slices.map((s) => s.id));
  });

  it("blank/whitespace names fall back to 'Unknown Creator'", () => {
    const { slices } = bucketTopCreators([
      { creatorId: "a", name: "  ", value: 3 },
      { creatorId: "b", name: null, value: 2 },
    ]);
    expect(slices.map((s) => s.label)).toEqual([
      "Unknown Creator",
      "Unknown Creator",
    ]);
  });
});

describe("buildCreatorColorMap · stable cross-card colors", () => {
  it("assigns palette hues in totalViews-desc rank order", () => {
    const map = buildCreatorColorMap([
      rollup("low", 10),
      rollup("high", 1000),
      rollup("mid", 100),
    ]);
    expect(map.get("high")).toBe(CREATOR_SHARE_PALETTE[0]);
    expect(map.get("mid")).toBe(CREATOR_SHARE_PALETTE[1]);
    expect(map.get("low")).toBe(CREATOR_SHARE_PALETTE[2]);
  });

  it("is INSENSITIVE to input order — the same creator always maps to the same hue", () => {
    const creators = [rollup("a", 50), rollup("b", 500), rollup("c", 5)];
    const shuffled = [creators[2], creators[0], creators[1]];
    const m1 = buildCreatorColorMap(creators);
    const m2 = buildCreatorColorMap(shuffled);
    for (const c of creators) {
      expect(m2.get(c.creatorId)).toBe(m1.get(c.creatorId));
    }
  });

  it("breaks view ties by videos desc, then creatorId asc", () => {
    const map = buildCreatorColorMap([
      rollup("b", 100, 1),
      rollup("a", 100, 1),
      rollup("c", 100, 9), // more videos → outranks the a/b tie
    ]);
    expect(map.get("c")).toBe(CREATOR_SHARE_PALETTE[0]);
    expect(map.get("a")).toBe(CREATOR_SHARE_PALETTE[1]);
    expect(map.get("b")).toBe(CREATOR_SHARE_PALETTE[2]);
  });

  it("wraps the palette beyond 10 creators (rank 11 reuses hue 1)", () => {
    const creators = Array.from({ length: 12 }, (_, i) =>
      rollup(`c${String(i).padStart(2, "0")}`, 1200 - i * 10),
    );
    const map = buildCreatorColorMap(creators);
    expect(map.get("c10")).toBe(CREATOR_SHARE_PALETTE[0]);
    expect(map.get("c11")).toBe(CREATOR_SHARE_PALETTE[1]);
  });

  it("the 10 palette hues are pairwise distinct and exclude the Others color", () => {
    expect(CREATOR_SHARE_PALETTE).toHaveLength(TOP_CREATOR_LIMIT);
    expect(new Set(CREATOR_SHARE_PALETTE).size).toBe(
      CREATOR_SHARE_PALETTE.length,
    );
    expect(CREATOR_SHARE_PALETTE).not.toContain(OTHERS_COLOR);
  });
});
