import { describe, it, expect } from "vitest";
import {
  INSPIRATION_VIDEO_SORTS,
  sortInspirationVideos,
  type InspirationVideoSort,
} from "@/lib/inspiration/video-sort";

describe("inspiration video sort", () => {
  it("exposes exactly the shared keys used by InspirationSection", () => {
    expect(INSPIRATION_VIDEO_SORTS.map((s) => s.value)).toEqual([
      "recent",
      "views",
    ]);
    expect(INSPIRATION_VIDEO_SORTS.map((s) => s.label)).toEqual([
      "Most Recent",
      "Most Viewed",
    ]);
  });

  const rows = [
    { id: "old-viral", viewCount: 9000, postedAt: "2026-01-01T00:00:00.000Z" },
    { id: "new-quiet", viewCount: 10, postedAt: "2026-08-01T00:00:00.000Z" },
    { id: "mid", viewCount: 500, postedAt: "2026-06-01T00:00:00.000Z" },
  ];

  it("Most Recent orders by postedAt desc", () => {
    const sorted = sortInspirationVideos(rows, "recent");
    expect(sorted.map((r) => r.id)).toEqual([
      "new-quiet",
      "mid",
      "old-viral",
    ]);
  });

  it("Most Viewed orders by viewCount desc", () => {
    const sorted = sortInspirationVideos(rows, "views");
    expect(sorted.map((r) => r.id)).toEqual([
      "old-viral",
      "mid",
      "new-quiet",
    ]);
  });

  it("tie-breaks equal keys by id so order is stable", () => {
    const tied: Array<{
      id: string;
      viewCount: number;
      postedAt: string;
    }> = [
      { id: "b", viewCount: 100, postedAt: "2026-06-01T00:00:00.000Z" },
      { id: "a", viewCount: 100, postedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const recent: InspirationVideoSort = "recent";
    const views: InspirationVideoSort = "views";
    expect(sortInspirationVideos(tied, recent).map((r) => r.id)).toEqual([
      "a",
      "b",
    ]);
    expect(sortInspirationVideos(tied, views).map((r) => r.id)).toEqual([
      "a",
      "b",
    ]);
  });
});
