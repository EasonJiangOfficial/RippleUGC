/**
 * Public-safe views-over-time series for a creator portfolio.
 *
 * Same UTC-day bucketing idea as `buildViewsByPlatform` in
 * `lib/community/dashboard/trends.ts`, without importing that server module
 * (it pulls pay / Prisma into callers). Money fields never belong here.
 *
 * Callers: lib/marketplace/profile.ts (assemble), 
 * components/marketplace/PortfolioAnalyticsCharts.tsx,
 * lib/marketplace/__tests__/views-series.test.ts.
 *
 * Point shape: { date: "2026-08-24", views: 100 } — ISO date, no money.
 */

export interface PublicViewsPoint {
  date: string;
  views: number;
}

export function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Ceiling on the number of points ANY public-portfolio time series serializes.
 *
 * The public portfolio is server-rendered for anonymous visitors, and its
 * "All time" range resolves to a NULL window — so a series spanned the
 * creator's earliest post to now at one row PER DAY, with no bound. Measured
 * on production 2026-08-25 over the 64 portfolios that have content: the
 * longest span is 4750 days (one creator whose oldest row carries a 13-year-old
 * `postedAt`), which serialized ~4750 rows EACH for `viewsSeries`,
 * `engagementSeries` and `dealViews.series` on every unauthenticated request.
 * The widest deal chart, 926 days x 8 deals, serialized 7408 cells.
 *
 * 180 is chosen because a 220px-tall chart cannot resolve more points than
 * that anyway, so nothing legible is lost. The SPAN is not truncated: a longer
 * range widens each BUCKET rather than dropping its oldest end, so "All time"
 * still means all time and every total stays exact.
 */
export const MAX_SERIES_BUCKETS = 180;

function utcDayIndex(date: Date): number {
  return Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) /
      DAY_MS,
  );
}

/**
 * The bucket grid a series is built on: the ordered bucket keys (oldest →
 * newest) plus the lookup that maps one post's date onto them. Every public
 * series builds on this, so neighbouring charts cannot end up plotting
 * different windows.
 */
export interface SeriesGrid {
  /** Bucket keys, oldest → newest. At most `MAX_SERIES_BUCKETS` of them. */
  keys: string[];
  /** Days each bucket covers. 1 until the span exceeds the ceiling. */
  step: number;
  /** The bucket `at` belongs to, or null when it falls outside the grid. */
  keyFor(at: Date): string | null;
}

export function seriesGrid(end: Date, days: number): SeriesGrid {
  const span = Math.max(1, days);
  const step = Math.max(1, Math.ceil(span / MAX_SERIES_BUCKETS));
  const count = Math.ceil(span / step);
  const endIdx = utcDayIndex(end);

  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    keys.push(toDateKey(new Date((endIdx - i * step) * DAY_MS)));
  }

  return {
    keys,
    step,
    keyFor(at: Date): string | null {
      const delta = endIdx - utcDayIndex(at);
      if (delta < 0) return null; // later than the grid's end
      const i = Math.floor(delta / step);
      return i >= count ? null : keys[count - 1 - i];
    },
  };
}

/** The grid's keys. Unchanged output for any span within the ceiling. */
export function dayKeysEndingAt(end: Date, days: number): string[] {
  return seriesGrid(end, days).keys;
}

export function buildPublicViewsSeries(
  posts: readonly { postedAt: Date | string | null; viewCount: number | null }[],
  now: Date = new Date(),
  days = 30,
): PublicViewsPoint[] {
  const grid = seriesGrid(now, days);
  const byDay = new Map<string, number>(grid.keys.map((k) => [k, 0]));
  for (const p of posts) {
    if (!p.postedAt) continue;
    const at = p.postedAt instanceof Date ? p.postedAt : new Date(p.postedAt);
    if (Number.isNaN(at.getTime())) continue;
    const key = grid.keyFor(at);
    if (key === null) continue;
    byDay.set(key, (byDay.get(key) ?? 0) + (p.viewCount ?? 0));
  }
  return grid.keys.map((date) => ({ date, views: byDay.get(date) ?? 0 }));
}

export function viewsSeriesHasData(
  series: readonly PublicViewsPoint[],
): boolean {
  return series.some((p) => p.views > 0);
}
