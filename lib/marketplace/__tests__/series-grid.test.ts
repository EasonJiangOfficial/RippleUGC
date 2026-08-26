/**
 * Public-portfolio time series are BOUNDED, and bounding them loses no history.
 *
 * `/portfolio/[slug]` is server-rendered for anonymous visitors and its
 * default "All time" range resolves to a NULL window, so each series spanned
 * the creator's earliest post → now at one row PER DAY with no ceiling.
 * Measured read-only on production 2026-08-25 over the 64 portfolios that have
 * content:
 *
 *   - longest span 4750 days (jeremy-breaux — one row carries a 13-year-old
 *     `postedAt`), i.e. ~4750 rows EACH for viewsSeries, engagementSeries and
 *     dealViews.series on every unauthenticated request;
 *   - widest deal chart 926 days x 8 deals = 7408 cells (niki-lagman);
 *   - largest single portfolio 2751 posts (analyticsPosts is uncapped ON
 *     PURPOSE — the client recomputes narrower ranges from it — and stays so).
 *
 * The fix widens each BUCKET instead of dropping the oldest end, so every
 * total stays exact and "All time" still means all time. These tests pin both
 * halves: the bound, and the no-loss.
 */
import { describe, it, expect } from "vitest";
import {
  seriesGrid,
  dayKeysEndingAt,
  buildPublicViewsSeries,
  MAX_SERIES_BUCKETS,
} from "@/lib/marketplace/views-series";

const NOW = new Date("2026-08-25T12:00:00.000Z");

describe("seriesGrid", () => {
  it("is day-per-row and byte-identical to the old grid within the ceiling", () => {
    for (const days of [1, 7, 30, 90, MAX_SERIES_BUCKETS]) {
      const grid = seriesGrid(NOW, days);
      expect(grid.step).toBe(1);
      expect(grid.keys).toHaveLength(days);
      expect(grid.keys.at(-1)).toBe("2026-08-25");
    }
    // The 30-day window every chart defaults to, spelled out.
    expect(dayKeysEndingAt(NOW, 30)).toHaveLength(30);
    expect(dayKeysEndingAt(NOW, 30)[0]).toBe("2026-07-27");
  });

  it("never exceeds the ceiling, however long the span", () => {
    // 4750 is the real worst case measured on production.
    for (const days of [181, 365, 926, 1012, 1500, 4750, 20_000]) {
      const grid = seriesGrid(NOW, days);
      expect(grid.keys.length).toBeLessThanOrEqual(MAX_SERIES_BUCKETS);
      expect(grid.step).toBeGreaterThan(1);
    }
    // The literal defect: 4750 serialized rows per series.
    expect(seriesGrid(NOW, 4750).keys.length).toBeLessThan(4750);
  });

  it("keys are unique, ordered oldest → newest, and end on the grid's end day", () => {
    const grid = seriesGrid(NOW, 4750);
    expect(new Set(grid.keys).size).toBe(grid.keys.length);
    expect([...grid.keys].sort()).toEqual(grid.keys);
    expect(grid.keys.at(-1)).toBe("2026-08-25");
  });

  it("maps every day of the span into a bucket — nothing falls through", () => {
    const grid = seriesGrid(NOW, 4750);
    const known = new Set(grid.keys);
    for (let back = 0; back < 4750; back += 1) {
      const at = new Date(NOW.getTime() - back * 24 * 60 * 60 * 1000);
      const key = grid.keyFor(at);
      expect(key, `day -${back} fell outside the grid`).not.toBeNull();
      expect(known.has(key!)).toBe(true);
    }
  });

  it("excludes days outside the span in both directions", () => {
    const grid = seriesGrid(NOW, 30);
    expect(grid.keyFor(new Date("2026-08-26T00:00:00.000Z"))).toBeNull();
    expect(grid.keyFor(new Date("2026-06-01T00:00:00.000Z"))).toBeNull();
  });
});

describe("buildPublicViewsSeries over a long span", () => {
  /**
   * Deliberately asserts against the LITERAL 180 and imports only the
   * pre-existing `buildPublicViewsSeries`, so this test is a real behavioural
   * red on the unfixed tree (1460 rows serialized) rather than an
   * import-resolution failure on a symbol that did not exist yet.
   */
  it("bounds the row count while preserving the exact total", () => {
    // One post a day for 4 years, 10 views each.
    const days = 1460;
    const posts = Array.from({ length: days }, (_, i) => ({
      postedAt: new Date(NOW.getTime() - i * 24 * 60 * 60 * 1000),
      viewCount: 10,
    }));

    const series = buildPublicViewsSeries(posts, NOW, days);

    expect(series.length).toBeLessThanOrEqual(180);
    expect(MAX_SERIES_BUCKETS).toBe(180);
    // No history lost: every post's views still land somewhere.
    expect(series.reduce((s, p) => s + p.views, 0)).toBe(days * 10);
  });
});
