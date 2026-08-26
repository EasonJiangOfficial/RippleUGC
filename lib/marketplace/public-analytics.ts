/**
 * Public-safe chart series for /portfolio/[slug].
 *
 * Same non-pay visuals as the creator analytics page (views over time,
 * engagement, views by UGC deal, platform mix, view distribution).
 * No earnings, CPM, payout, or email fields.
 *
 * Callers: lib/marketplace/profile.ts, PortfolioAnalyticsCharts.tsx,
 * fixtures and tests.
 */
import type { DashboardRangeKey, DashboardWindow } from "@/lib/dashboard/range";
import { resolveDashboardWindow } from "@/lib/dashboard/range";
import type { MarketplacePlatform } from "./types";
import {
  buildPublicViewsSeries,
  seriesGrid,
  toDateKey,
  type PublicViewsPoint,
} from "./views-series";

export const PUBLIC_VIEW_BUCKETS: ReadonlyArray<{
  label: string;
  min: number;
  max: number | null;
}> = [
  { label: "0", min: 0, max: 1 },
  { label: "1-100", min: 1, max: 100 },
  { label: "100-1K", min: 100, max: 1_000 },
  { label: "1K-10K", min: 1_000, max: 10_000 },
  { label: "10K-100K", min: 10_000, max: 100_000 },
  { label: "100K-1M", min: 100_000, max: 1_000_000 },
  { label: "1M+", min: 1_000_000, max: null },
];

const PLATFORMS: MarketplacePlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

export interface PublicAnalyticsPost {
  platform: string;
  viewCount: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | string | null;
  unifiedVideoId?: string | null;
  dealId?: string | null;
  dealName?: string | null;
}

export interface PublicPlatformSlice {
  platform: MarketplacePlatform;
  value: number;
  pct: number;
}

export interface PublicViewBucket {
  label: string;
  count: number;
}

export interface PublicDeal {
  id: string;
  name: string;
}

export interface PublicDealViews {
  deals: PublicDeal[];
  series: Record<string, number | string>[];
}

export interface PublicEngagementPoint {
  date: string;
  views: number;
  interactions: number;
  rate: number;
}

export interface PublicPortfolioCharts {
  platformViews: PublicPlatformSlice[];
  platformVideos: PublicPlatformSlice[];
  viewDistribution: PublicViewBucket[];
  dealViews: PublicDealViews;
  engagementSeries: PublicEngagementPoint[];
  totalLikes: number;
  totalComments: number;
  /** Distinct videos (one UnifiedVideo across platforms counts once). */
  uniqueVideoCount: number;
}

export const EMPTY_PUBLIC_CHARTS: PublicPortfolioCharts = {
  platformViews: [],
  platformVideos: [],
  viewDistribution: [],
  dealViews: { deals: [], series: [] },
  engagementSeries: [],
  totalLikes: 0,
  totalComments: 0,
  uniqueVideoCount: 0,
};

function isPlatform(value: string): value is MarketplacePlatform {
  return (PLATFORMS as string[]).includes(value);
}

function pctOf(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 100);
}

/** Missing readings are null. Do not coerce them to 0. */
function knownViewCount(p: PublicAnalyticsPost): number | null {
  return typeof p.viewCount === "number" && Number.isFinite(p.viewCount)
    ? p.viewCount
    : null;
}

function postedDate(postedAt: Date | string | null | undefined): Date | null {
  if (!postedAt) return null;
  const at = postedAt instanceof Date ? postedAt : new Date(postedAt);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function buildPublicPlatformViews(
  posts: readonly PublicAnalyticsPost[],
): PublicPlatformSlice[] {
  const views: Record<MarketplacePlatform, number> = {
    INSTAGRAM: 0,
    TIKTOK: 0,
    YOUTUBE: 0,
    FACEBOOK: 0,
  };
  for (const p of posts) {
    if (!isPlatform(p.platform)) continue;
    const viewsKnown = knownViewCount(p);
    if (viewsKnown == null) continue;
    views[p.platform] += viewsKnown;
  }
  const total = PLATFORMS.reduce((sum, plat) => sum + views[plat], 0);
  return PLATFORMS.map((platform) => ({
    platform,
    value: views[platform],
    pct: pctOf(views[platform], total),
  }));
}

/** Distinct videos: one UnifiedVideo on IG + TikTok is 1, matching profile.videoCount. */
export function countUniquePublicVideos(
  posts: readonly PublicAnalyticsPost[],
): number {
  const unified = new Set<string>();
  let standalone = 0;
  for (const p of posts) {
    if (!isPlatform(p.platform)) continue;
    if (p.unifiedVideoId) unified.add(p.unifiedVideoId);
    else standalone += 1;
  }
  return unified.size + standalone;
}

export function buildPublicPlatformVideos(
  posts: readonly PublicAnalyticsPost[],
): PublicPlatformSlice[] {
  const unified = new Map<MarketplacePlatform, Set<string>>();
  const standalone: Record<MarketplacePlatform, number> = {
    INSTAGRAM: 0,
    TIKTOK: 0,
    YOUTUBE: 0,
    FACEBOOK: 0,
  };
  for (const plat of PLATFORMS) unified.set(plat, new Set());
  for (const p of posts) {
    if (!isPlatform(p.platform)) continue;
    if (p.unifiedVideoId) {
      unified.get(p.platform)?.add(p.unifiedVideoId);
    } else {
      standalone[p.platform] += 1;
    }
  }
  const counts = PLATFORMS.map((platform) => ({
    platform,
    value: (unified.get(platform)?.size ?? 0) + standalone[platform],
  }));
  const total = counts.reduce((sum, row) => sum + row.value, 0);
  return counts.map((row) => ({ ...row, pct: pctOf(row.value, total) }));
}

export function buildPublicViewDistribution(
  posts: readonly PublicAnalyticsPost[],
): PublicViewBucket[] {
  const counts = PUBLIC_VIEW_BUCKETS.map(() => 0);
  for (const p of posts) {
    const v = knownViewCount(p);
    if (v == null) continue;
    for (let i = 0; i < PUBLIC_VIEW_BUCKETS.length; i += 1) {
      const b = PUBLIC_VIEW_BUCKETS[i];
      if (v >= b.min && (b.max === null || v < b.max)) {
        counts[i] += 1;
        break;
      }
    }
  }
  return PUBLIC_VIEW_BUCKETS.map((b, i) => ({
    label: b.label,
    count: counts[i],
  }));
}

export function buildPublicDealViews(
  posts: readonly PublicAnalyticsPost[],
  now: Date = new Date(),
  days = 30,
): PublicDealViews {
  const dealsById = new Map<string, string>();
  for (const p of posts) {
    if (!p.dealId || !p.dealName?.trim()) continue;
    dealsById.set(p.dealId, p.dealName.trim());
  }
  const deals = [...dealsById.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 8);
  if (deals.length === 0) return { deals: [], series: [] };

  const grid = seriesGrid(now, days);
  const series = grid.keys.map((date) => {
    const row: Record<string, number | string> = { date };
    for (const d of deals) row[d.id] = 0;
    return row;
  });
  const index = new Map(grid.keys.map((k, i) => [k, i]));
  for (const p of posts) {
    if (!p.dealId || !dealsById.has(p.dealId)) continue;
    const at = postedDate(p.postedAt);
    if (!at) continue;
    const key = grid.keyFor(at);
    if (key === null) continue;
    const i = index.get(key);
    if (i === undefined) continue;
    const viewsKnown = knownViewCount(p);
    if (viewsKnown == null) continue;
    series[i][p.dealId] = Number(series[i][p.dealId] ?? 0) + viewsKnown;
  }
  return { deals, series };
}

export function buildPublicEngagementSeries(
  posts: readonly PublicAnalyticsPost[],
  now: Date = new Date(),
  days = 30,
): PublicEngagementPoint[] {
  const grid = seriesGrid(now, days);
  const keys = grid.keys;
  const byDay = new Map(
    keys.map((k) => [k, { views: 0, interactions: 0 }]),
  );
  for (const p of posts) {
    const at = postedDate(p.postedAt);
    if (!at) continue;
    const key = grid.keyFor(at);
    if (key === null) continue;
    const bucket = byDay.get(key);
    if (!bucket) continue;
    const viewsKnown = knownViewCount(p);
    if (viewsKnown == null) continue;
    bucket.views += viewsKnown;
    bucket.interactions += (p.likeCount ?? 0) + (p.commentCount ?? 0);
  }
  return keys.map((date) => {
    const bucket = byDay.get(date) ?? { views: 0, interactions: 0 };
    return {
      date,
      views: bucket.views,
      interactions: bucket.interactions,
      rate: bucket.views === 0 ? 0 : bucket.interactions / bucket.views,
    };
  });
}

export function buildPublicPortfolioCharts(
  posts: readonly PublicAnalyticsPost[],
  now: Date = new Date(),
  days = 30,
): PublicPortfolioCharts {
  let totalLikes = 0;
  let totalComments = 0;
  for (const p of posts) {
    totalLikes += p.likeCount ?? 0;
    totalComments += p.commentCount ?? 0;
  }
  return {
    platformViews: buildPublicPlatformViews(posts),
    platformVideos: buildPublicPlatformVideos(posts),
    viewDistribution: buildPublicViewDistribution(posts),
    dealViews: buildPublicDealViews(posts, now, days),
    engagementSeries: buildPublicEngagementSeries(posts, now, days),
    totalLikes,
    totalComments,
    uniqueVideoCount: countUniquePublicVideos(posts),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function windowEndMs(to: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return Date.parse(`${to}T23:59:59.999Z`);
  }
  return new Date(to).getTime();
}

export function filterPostsInWindow(
  posts: readonly PublicAnalyticsPost[],
  window: DashboardWindow | null,
): PublicAnalyticsPost[] {
  if (!window) return [...posts];
  const from = new Date(window.from).getTime();
  const to = windowEndMs(window.to);
  return posts.filter((p) => {
    const at = postedDate(p.postedAt);
    if (!at) return false;
    const t = at.getTime();
    return t >= from && t <= to;
  });
}

function seriesDays(
  posts: readonly PublicAnalyticsPost[],
  window: DashboardWindow | null,
  now: Date,
): { days: number; end: Date } {
  if (window) {
    const end = new Date(windowEndMs(window.to));
    const start = new Date(window.from);
    const span = Math.max(
      1,
      Math.ceil((end.getTime() - start.getTime()) / DAY_MS),
    );
    return { days: span, end };
  }
  let earliest = now;
  for (const p of posts) {
    const at = postedDate(p.postedAt);
    if (at && at < earliest) earliest = at;
  }
  const days = Math.max(
    1,
    Math.ceil((now.getTime() - earliest.getTime()) / DAY_MS) + 1,
  );
  return { days, end: now };
}

export interface PublicAnalyticsRange {
  viewsSeries: PublicViewsPoint[];
  charts: PublicPortfolioCharts;
}

/** Recompute every public chart from posts for a dashboard range. */
export function buildPublicAnalyticsForRange(
  posts: readonly PublicAnalyticsPost[],
  range: DashboardRangeKey,
  opts: { customStart?: string; customEnd?: string; now?: Date } = {},
): PublicAnalyticsRange {
  const now = opts.now ?? new Date();
  const window = resolveDashboardWindow(range, {
    customStart: opts.customStart,
    customEnd: opts.customEnd,
    now,
  });
  const filtered = filterPostsInWindow(posts, window);
  const { days, end } = seriesDays(filtered, window, now);
  return {
    viewsSeries: buildPublicViewsSeries(
      filtered.map((p) => ({
        postedAt: p.postedAt ?? null,
        viewCount: knownViewCount(p) ?? 0,
      })),
      end,
      days,
    ),
    charts: buildPublicPortfolioCharts(filtered, end, days),
  };
}

/** Flattened all-time charts already on the public profile DTO. */
export interface PublicAnalyticsProfileSource {
  analyticsPosts?: readonly PublicAnalyticsPost[] | null;
  viewsSeries: PublicViewsPoint[];
  platformViews: PublicPlatformSlice[];
  platformVideos: PublicPlatformSlice[];
  viewDistribution: PublicViewBucket[];
  dealViews: PublicDealViews;
  engagementSeries: PublicEngagementPoint[];
  totalLikes: number;
  totalComments: number;
  videoCount?: number;
}

/**
 * All time uses the server payload (full stats). A client post slice must
 * not recompute All time. Other ranges recompute from ordered posts.
 */
export function resolvePublicAnalytics(
  profile: PublicAnalyticsProfileSource,
  range: DashboardRangeKey,
  opts: { customStart?: string; customEnd?: string; now?: Date } = {},
): PublicAnalyticsRange {
  const posts = profile.analyticsPosts ?? [];
  if (range === "all" || posts.length === 0) {
    return {
      viewsSeries: profile.viewsSeries,
      charts: {
        platformViews: profile.platformViews,
        platformVideos: profile.platformVideos,
        viewDistribution: profile.viewDistribution,
        dealViews: profile.dealViews,
        engagementSeries: profile.engagementSeries,
        totalLikes: profile.totalLikes,
        totalComments: profile.totalComments,
        uniqueVideoCount:
          profile.videoCount ?? countUniquePublicVideos(posts),
      },
    };
  }
  return buildPublicAnalyticsForRange(posts, range, opts);
}

export function platformSliceHasData(
  slices: readonly PublicPlatformSlice[],
): boolean {
  return slices.some((s) => s.value > 0);
}

export function viewDistributionHasData(
  buckets: readonly PublicViewBucket[],
): boolean {
  return buckets.some((b) => b.count > 0);
}

export function dealViewsHasData(dealViews: PublicDealViews): boolean {
  return dealViews.deals.some((d) =>
    dealViews.series.some((row) => Number(row[d.id] ?? 0) > 0),
  );
}

export function engagementSeriesHasData(
  series: readonly PublicEngagementPoint[],
): boolean {
  return series.some((p) => p.views > 0 || p.interactions > 0);
}
