/**
 * lib/ultra/revision-stats.ts — pure aggregation for the admin "Revision
 * iterations" rollup (owner directive 2026-07-10: "iterations per brand
 * should be tracked"; amended same day — Ultra is Ripple's OWN creator offer,
 * not brand-exclusive, so a byCreator view must include null-brandId events).
 *
 * Deliberately prisma-free: GET /api/admin/ultra/revision-stats runs the
 * query and this module turns the raw PostRevisionEvent rows into both
 * rollup shapes, so every grouping/exclusion edge case is testable without DB
 * mocks (matches lib/ultra/ops-panel.ts's pure-module convention).
 *
 * SOURCE FILTER (single point of truth — both rollups): only VA_BRAND and
 * BRAND_DIRECT are "brand-driven" revisions. CREATOR (the creator's own
 * self-revision) is excluded from BOTH the by-brand AND by-creator rollups —
 * a creator re-doing their own cut must never inflate either number.
 *
 * byBrand EXCLUDES null brandId (no brand to attribute to).
 * byCreator INCLUDES null-brandId brand-driven events (an Ultra creator's own
 * -content post has no sponsoring brand, but a VA still drove the revision).
 *
 * MONEY-FREE: no pay/earnings field, ever.
 */

const BRAND_DRIVEN_SOURCES = new Set(["VA_BRAND", "BRAND_DIRECT"]);

function isBrandDrivenSource(source: string): boolean {
  return BRAND_DRIVEN_SOURCES.has(source);
}

export interface RevisionEventRow {
  readonly source: string;
  readonly brandId: string | null;
  readonly creatorUserId: string;
  readonly scheduledPostId: string;
  readonly createdAt: Date;
}

export interface RevisionRollupRow {
  readonly id: string;
  readonly name: string;
  readonly totalIterations: number;
  readonly distinctPosts: number;
  readonly avgIterationsPerPost: number;
  readonly lastIterationAt: string;
}

interface Agg {
  total: number;
  posts: Set<string>;
  last: Date;
}

function aggregate(
  rows: readonly RevisionEventRow[],
  keyOf: (r: RevisionEventRow) => string | null,
): Map<string, Agg> {
  const map = new Map<string, Agg>();
  for (const r of rows) {
    if (!isBrandDrivenSource(r.source)) continue;
    const key = keyOf(r);
    if (key == null) continue;
    const existing = map.get(key);
    if (existing) {
      existing.total += 1;
      existing.posts.add(r.scheduledPostId);
      if (r.createdAt > existing.last) existing.last = r.createdAt;
    } else {
      map.set(key, { total: 1, posts: new Set([r.scheduledPostId]), last: r.createdAt });
    }
  }
  return map;
}

function toSortedRows(
  agg: Map<string, Agg>,
  names: ReadonlyMap<string, string>,
): RevisionRollupRow[] {
  const rows: RevisionRollupRow[] = Array.from(agg.entries()).map(([id, a]) => ({
    id,
    name: names.get(id) ?? "Unknown",
    totalIterations: a.total,
    distinctPosts: a.posts.size,
    // 2dp, avoiding floating-point drift (e.g. 0.1 + 0.2) via round-to-cents style math.
    avgIterationsPerPost: Math.round((a.total / a.posts.size) * 100) / 100,
    lastIterationAt: a.last.toISOString(),
  }));
  rows.sort((a, b) => b.totalIterations - a.totalIterations);
  return rows;
}

/** Per-brand rollup — excludes null brandId (nothing to attribute to). */
export function buildByBrandRollup(
  rows: readonly RevisionEventRow[],
  brandNames: ReadonlyMap<string, string>,
): RevisionRollupRow[] {
  const agg = aggregate(rows, (r) => r.brandId);
  return toSortedRows(agg, brandNames);
}

/**
 * Per-creator rollup — INCLUDES null-brandId brand-driven events (a VA's
 * revision on an Ultra creator's own-content post, with no sponsoring brand).
 */
export function buildByCreatorRollup(
  rows: readonly RevisionEventRow[],
  creatorNames: ReadonlyMap<string, string>,
): RevisionRollupRow[] {
  const agg = aggregate(rows, (r) => r.creatorUserId);
  return toSortedRows(agg, creatorNames);
}
