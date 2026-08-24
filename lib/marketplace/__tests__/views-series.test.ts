import { describe, it, expect } from "vitest";
import {
  buildPublicViewsSeries,
  viewsSeriesHasData,
} from "@/lib/marketplace/views-series";

describe("buildPublicViewsSeries", () => {
  it("zero-seeds a 30-day window and buckets views by UTC day", () => {
    const now = new Date("2026-08-24T15:00:00.000Z");
    const series = buildPublicViewsSeries(
      [
        { postedAt: new Date("2026-08-24T01:00:00.000Z"), viewCount: 100 },
        { postedAt: new Date("2026-08-23T22:00:00.000Z"), viewCount: 50 },
        { postedAt: new Date("2026-07-01T00:00:00.000Z"), viewCount: 999 },
      ],
      now,
      30,
    );
    expect(series).toHaveLength(30);
    expect(series[29]).toEqual({ date: "2026-08-24", views: 100 });
    expect(series[28]).toEqual({ date: "2026-08-23", views: 50 });
    expect(series.reduce((sum, p) => sum + p.views, 0)).toBe(150);
    expect(viewsSeriesHasData(series)).toBe(true);
  });

  it("is empty-of-data when nothing posted in the window", () => {
    const series = buildPublicViewsSeries([], new Date("2026-08-24T00:00:00.000Z"), 7);
    expect(series).toHaveLength(7);
    expect(viewsSeriesHasData(series)).toBe(false);
  });
});
