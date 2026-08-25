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

export function dayKeysEndingAt(end: Date, days: number): string[] {
  const keys: string[] = [];
  const cursor = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()),
  );
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(cursor);
    d.setUTCDate(cursor.getUTCDate() - i);
    keys.push(toDateKey(d));
  }
  return keys;
}

export function buildPublicViewsSeries(
  posts: readonly { postedAt: Date | string | null; viewCount: number | null }[],
  now: Date = new Date(),
  days = 30,
): PublicViewsPoint[] {
  const keys = dayKeysEndingAt(now, days);
  const byDay = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const p of posts) {
    if (!p.postedAt) continue;
    const at = p.postedAt instanceof Date ? p.postedAt : new Date(p.postedAt);
    if (Number.isNaN(at.getTime())) continue;
    const key = toDateKey(at);
    if (!byDay.has(key)) continue;
    byDay.set(key, (byDay.get(key) ?? 0) + (p.viewCount ?? 0));
  }
  return keys.map((date) => ({ date, views: byDay.get(date) ?? 0 }));
}

export function viewsSeriesHasData(
  series: readonly PublicViewsPoint[],
): boolean {
  return series.some((p) => p.views > 0);
}
