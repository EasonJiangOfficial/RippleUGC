/**
 * lib/admin/costs-per-user-sort.ts — the ordering for the admin per-user costs
 * table (GET /api/admin/costs/per-user).
 *
 * Deliberately PURE and prisma-free so the exact same comparator is used by
 * three callers and can never drift between them:
 *   1. `lib/admin/costs-per-user.ts` — sorts the FULL candidate set on the
 *      server, BEFORE the page slice. Sorting a truncated page client-side
 *      would silently lie about who the top spender is.
 *   2. `app/api/admin/costs/per-user/route.ts` — validates the client's `sort`
 *      /`dir` params against `SORT_KEYS`/`SORT_DIRS` (allow-list; an unknown
 *      key is a 400, never a silent fallback to the default).
 *   3. the client table + the dev-only visual harness — same key names, same
 *      types, no parallel client-side re-sort.
 *
 * ── NULLS LAST ──────────────────────────────────────────────────────────────
 * Every nullable axis (community, last-active, an UNAVAILABLE storage
 * snapshot, an unrecognised plan) sorts LAST in BOTH directions. This repo has
 * shipped NULLS-first ordering bugs repeatedly; the rule here is absolute — a
 * row with no recorded value can never outrank a row that has one. It mirrors
 * the Prisma-side `orderBy: { x: { sort: "desc", nulls: "last" } }` convention
 * used elsewhere (e.g. lib/inspiration/select-errored-creators.ts).
 */

export const SORT_KEYS = [
  "user",
  "community",
  "brand",
  "tier",
  "posts",
  "storage",
  "usageCost",
  "lastActive",
  "margin",
  "mrr",
  "cost",
] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export const SORT_DIRS = ["asc", "desc"] as const;
export type SortDir = (typeof SORT_DIRS)[number];

/** Preserves the historical default of the table: most expensive user first. */
export const DEFAULT_SORT_KEY: SortKey = "cost";
export const DEFAULT_SORT_DIR: SortDir = "desc";

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === "string" && (SORT_KEYS as readonly string[]).includes(value);
}

export function isSortDir(value: unknown): value is SortDir {
  return typeof value === "string" && (SORT_DIRS as readonly string[]).includes(value);
}

/**
 * The direction a column opens on when it is newly selected: text reads best
 * A→Z, every quantity/recency reads best biggest-first (which is what an admin
 * scanning a costs table is looking for).
 */
export function defaultDirFor(key: SortKey): SortDir {
  return key === "user" || key === "community" || key === "brand" ? "asc" : "desc";
}

/**
 * The subset of a costs row this module reads. Structural on purpose — it
 * avoids importing the prisma-backed row type (and with it, prisma) into the
 * client bundle and the harness.
 */
export interface SortableCostRow {
  userId: string;
  name: string | null;
  email: string;
  currentTier: string;
  /**
   * Org names this creator belongs to, each already sorted A→Z. Kept as two
   * separate axes because they are two separate questions: a COMMUNITY org is
   * a metrics-only leader org, a BRAND org pays creators (see `OrgType` in
   * prisma/schema.prisma). "What is this community costing me" and "what is
   * this brand costing me" must be answerable independently.
   */
  communities: readonly string[];
  brands: readonly string[];
  posts: { qty: number };
  storage: { bytes: string; quality: string };
  usageCostCents: number;
  estCostCents: number;
  currentMrrCents: number;
  marginCents: number;
  lastActiveAt: string | null;
}

/** Plan tiers ranked by value, so "Tier desc" means ADMIN→FREE, not Z→A. */
const PLAN_RANK: Record<string, number> = { FREE: 0, PRO: 1, MAX: 2, ULTRA: 3, ADMIN: 4 };

/**
 * The comparable value for one row on one axis. `null` means "no recorded
 * value" and is what drives NULLS LAST — note that an `unavailable` storage
 * snapshot maps to null, NOT to 0: an unknown byte count must not be ranked
 * as if the user stored nothing.
 */
function sortValue(row: SortableCostRow, key: SortKey): number | string | null {
  switch (key) {
    case "user":
      return (row.name ?? row.email).toLowerCase();
    case "community":
      return row.communities[0]?.toLowerCase() ?? null;
    case "brand":
      return row.brands[0]?.toLowerCase() ?? null;
    case "tier":
      return PLAN_RANK[row.currentTier] ?? null;
    case "posts":
      return row.posts.qty;
    case "storage": {
      if (row.storage.quality === "unavailable") return null;
      const bytes = Number(row.storage.bytes);
      return Number.isFinite(bytes) ? bytes : null;
    }
    case "usageCost":
      return row.usageCostCents;
    case "lastActive": {
      if (!row.lastActiveAt) return null;
      const at = Date.parse(row.lastActiveAt);
      return Number.isFinite(at) ? at : null;
    }
    case "margin":
      return row.marginCents;
    case "mrr":
      return row.currentMrrCents;
    case "cost":
      return row.estCostCents;
  }
}

function compareValues(
  a: number | string | null,
  b: number | string | null,
  dir: SortDir,
): number {
  // NULLS LAST — in BOTH directions, and BEFORE `dir` is applied so flipping
  // the arrow can never float a null to the top.
  if (a === null || b === null) {
    if (a === b) return 0;
    return a === null ? 1 : -1;
  }
  const delta =
    typeof a === "string" && typeof b === "string"
      ? a.localeCompare(b)
      : (a as number) - (b as number);
  if (delta === 0) return 0;
  return dir === "desc" ? -delta : delta;
}

/**
 * Order a costs row set. Returns a NEW array (never mutates the input).
 *
 * Ties break deterministically on estimated cost desc, then userId — so the
 * same data always renders in the same order and pagination can never drop or
 * duplicate a row between pages.
 */
export function sortCostRows<T extends SortableCostRow>(
  rows: readonly T[],
  key: SortKey,
  dir: SortDir,
): T[] {
  return [...rows].sort((a, b) => {
    const primary = compareValues(sortValue(a, key), sortValue(b, key), dir);
    if (primary !== 0) return primary;
    if (a.estCostCents !== b.estCostCents) return b.estCostCents - a.estCostCents;
    return a.userId.localeCompare(b.userId);
  });
}

/**
 * Narrow the table to one community and/or one brand.
 *
 * This is the answer to "what is this community/brand costing me": a filter
 * plus the selection subtotal the caller renders alongside it, rather than an
 * alphabetical sort you then have to eyeball. Sorting by the same column is
 * still available for a whole-table grouped view.
 *
 * Matches ANY of the creator's orgs, not just their primary one — a creator on
 * two rosters belongs to both, and must appear under either filter. An empty
 * or absent value means "no filter"; an unknown one simply matches nothing.
 * Values are compared by equality in memory, never interpolated into a query.
 */
export interface CostRowFilter {
  community?: string | null;
  brand?: string | null;
}

export function filterCostRows<T extends SortableCostRow>(
  rows: readonly T[],
  filter: CostRowFilter,
): T[] {
  const community = filter.community || null;
  const brand = filter.brand || null;
  if (community === null && brand === null) return [...rows];
  return rows.filter(
    (row) =>
      (community === null || row.communities.includes(community)) &&
      (brand === null || row.brands.includes(brand)),
  );
}

/** Every distinct org name in the set, deduped and A→Z, for the filter menus. */
export function collectOrgNames(rows: readonly SortableCostRow[]): {
  communities: string[];
  brands: string[];
} {
  const communities = new Set<string>();
  const brands = new Set<string>();
  for (const row of rows) {
    for (const name of row.communities) communities.add(name);
    for (const name of row.brands) brands.add(name);
  }
  const sorted = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b));
  return { communities: sorted(communities), brands: sorted(brands) };
}
