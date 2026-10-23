import { describe, it, expect } from "vitest";
import {
  countQualifiedVideos,
  type QualifiedVideoPostRow,
} from "@/lib/brand/qualified-videos";

/** Build a minimal row; every field defaults to the "obviously qualifies" shape. */
function row(over: Partial<QualifiedVideoPostRow> = {}): QualifiedVideoPostRow {
  return {
    id: "post-1",
    unifiedVideoId: null,
    viewCount: 10_000,
    markedIrrelevantAt: null,
    ...over,
  };
}

describe("countQualifiedVideos", () => {
  it("counts a video that passes the minimum AND is not marked irrelevant", () => {
    const n = countQualifiedVideos(
      [row({ id: "p1", viewCount: 1_000 })],
      { basePayMinViews: 500 },
    );
    expect(n).toBe(1);
  });

  it("does NOT count a video that passes views but IS marked irrelevant", () => {
    const n = countQualifiedVideos(
      [
        row({
          id: "p1",
          viewCount: 5_000, // well above the minimum
          markedIrrelevantAt: new Date("2026-01-01"),
        }),
      ],
      { basePayMinViews: 500 },
    );
    expect(n).toBe(0);
  });

  it("does NOT count a video that is relevant but BELOW the minimum", () => {
    const n = countQualifiedVideos(
      [row({ id: "p1", viewCount: 400, markedIrrelevantAt: null })],
      { basePayMinViews: 500 },
    );
    expect(n).toBe(0);
  });

  it("pins the no-minimum-set case: basePayMinViews <= 0 qualifies every relevant video regardless of views", () => {
    const n = countQualifiedVideos(
      [
        row({ id: "p1", viewCount: 0 }),
        row({ id: "p2", viewCount: 1 }),
        row({ id: "p3", viewCount: 999_999 }),
      ],
      { basePayMinViews: 0 },
    );
    expect(n).toBe(3);
  });

  it("empty input is a legitimate 0, not NaN/undefined", () => {
    expect(countQualifiedVideos([], { basePayMinViews: 500 })).toBe(0);
    expect(countQualifiedVideos([], { basePayMinViews: 0 })).toBe(0);
  });

  it("de-dupes cross-platform copies of one video by unifiedVideoId — HIGHEST mode (default) uses the best copy's views", () => {
    const n = countQualifiedVideos(
      [
        row({ id: "p1", unifiedVideoId: "uv1", viewCount: 300 }),
        row({ id: "p2", unifiedVideoId: "uv1", viewCount: 600 }),
      ],
      { basePayMinViews: 500, viewAggregationMode: "HIGHEST" },
    );
    // One qualified video (the group's best copy clears 500), not two.
    expect(n).toBe(1);
  });

  it("HIGHEST mode: the group does NOT qualify when even its best copy misses the minimum", () => {
    const n = countQualifiedVideos(
      [
        row({ id: "p1", unifiedVideoId: "uv1", viewCount: 300 }),
        row({ id: "p2", unifiedVideoId: "uv1", viewCount: 400 }),
      ],
      { basePayMinViews: 500, viewAggregationMode: "HIGHEST" },
    );
    expect(n).toBe(0);
  });

  it("COMBINED mode sums the group's copies against the minimum, mirroring lib/pay-aggregate.ts groupPayViews", () => {
    const n = countQualifiedVideos(
      [
        row({ id: "p1", unifiedVideoId: "uv1", viewCount: 300 }),
        row({ id: "p2", unifiedVideoId: "uv1", viewCount: 300 }),
      ],
      { basePayMinViews: 500, viewAggregationMode: "COMBINED" },
    );
    // Neither copy alone clears 500, but the combined 600 does.
    expect(n).toBe(1);
  });

  it("a marked-irrelevant copy is excluded from its group BEFORE aggregation (COMBINED sums only the surviving copies)", () => {
    const n = countQualifiedVideos(
      [
        row({ id: "p1", unifiedVideoId: "uv1", viewCount: 300 }),
        row({
          id: "p2",
          unifiedVideoId: "uv1",
          viewCount: 300,
          markedIrrelevantAt: new Date("2026-01-01"),
        }),
      ],
      { basePayMinViews: 500, viewAggregationMode: "COMBINED" },
    );
    // Only the surviving 300-view copy counts — 300 < 500, so it fails.
    expect(n).toBe(0);
  });

  it("standalone (non-cross-posted) rows count individually, matching buildPlatformVideos' convention", () => {
    const n = countQualifiedVideos(
      [
        row({ id: "p1", unifiedVideoId: null, viewCount: 1_000 }),
        row({ id: "p2", unifiedVideoId: null, viewCount: 1_000 }),
      ],
      { basePayMinViews: 500 },
    );
    expect(n).toBe(2);
  });

  it("a view count exactly AT the minimum qualifies (>=, not >)", () => {
    const n = countQualifiedVideos(
      [row({ id: "p1", viewCount: 500 })],
      { basePayMinViews: 500 },
    );
    expect(n).toBe(1);
  });
});
