/**
 * The creator-roster SORT + RANK contract, shared by both roster surfaces.
 *
 * Owner's parity rule: "there should be the same options on all the
 * components". Before this module the brand table offered no name sort and the
 * community select offered no accounts / avg-views sort.
 *
 * The brand roster is a sortable TABLE and the community roster is a card grid
 * with a <select>. That presentational split is a KNOWN, UNRESOLVED PARITY GAP
 * — NOT a design decision this module blesses. It is not closed here because
 * the two roster payloads differ (see the gap note in
 * __tests__/components/CreatorsRosterParity.component.test.tsx). What this
 * module does is make everything that CAN be shared actually shared, so the gap
 * is only ever the container:
 *   - the sort option SET, its labels and its primary directions;
 *   - the canonical program RANKING and the rank badge both rosters render
 *     from it ({@link rankByCanonicalOrder}, components/org/CreatorRankBadge).
 *
 * The ONLY principled exception is MONEY ({@link BRAND_ONLY_MONEY_COLUMNS}):
 * the community roster is money-free by design (CR-8), so Total Paid and CPM
 * are deliberately outside the shared set. Rank is NOT a money exception and is
 * therefore NOT brand-only.
 *
 * Pure data + pure helpers — no React, safe to import from either side.
 */

/** A sort dimension both rosters must offer. */
export type CreatorSortKey =
  | "views"
  | "videos"
  | "avgViews"
  | "accounts"
  | "name";

/**
 * The shared option set, in the order each surface presents it (the default
 * sort, "views", first).
 */
export const SHARED_CREATOR_SORT_KEYS: readonly CreatorSortKey[] = [
  "views",
  "videos",
  "avgViews",
  "accounts",
  "name",
];

/** Column-header label used by the brand table. */
export const CREATOR_SORT_COLUMN_LABEL: Record<CreatorSortKey, string> = {
  views: "Views",
  videos: "Videos",
  avgViews: "Avg / Video",
  accounts: "Accounts",
  name: "Creator",
};

/**
 * Which direction each dimension READS first — the direction a surface applies
 * when the user newly selects that dimension, and the one the community grid
 * lists first. Identity sorts A–Z; every metric reads highest-first.
 */
export const CREATOR_SORT_PRIMARY_DIR: Record<CreatorSortKey, "asc" | "desc"> = {
  views: "desc",
  videos: "desc",
  avgViews: "desc",
  accounts: "desc",
  name: "asc",
};

/** Dropdown labels used by the community card grid, per direction. */
export const CREATOR_SORT_OPTION_LABEL: Record<
  CreatorSortKey,
  { desc: string; asc: string }
> = {
  views: { desc: "Most views", asc: "Fewest views" },
  videos: { desc: "Most videos", asc: "Fewest videos" },
  avgViews: { desc: "Highest avg views", asc: "Lowest avg views" },
  accounts: { desc: "Most accounts", asc: "Fewest accounts" },
  name: { desc: "Name (Z–A)", asc: "Name (A–Z)" },
};

/** Avg views per posted video (0 when the creator has posted nothing). */
export function avgViewsPerVideo(c: {
  videoCount: number;
  totalViews: number;
}): number {
  return c.videoCount > 0 ? Math.round(c.totalViews / c.videoCount) : 0;
}

/* -------------------------------------------------------------------------- */
/* Canonical program RANKING — shared by both rosters                          */
/* -------------------------------------------------------------------------- */

/**
 * The header label the brand table gives the rank column. Rank is NOT a sort
 * dimension in {@link SHARED_CREATOR_SORT_KEYS} (it IS the default ordering,
 * i.e. views-desc with tie-breaks — offering it as a second "sort by" option
 * next to "Most views" would be redundant noise). It is exported so the parity
 * guard can name the shared concept instead of hard-coding a brand-only
 * allowlist entry for it.
 */
export const CREATOR_RANK_LABEL = "Rank";

/**
 * The ONLY columns that are legitimately brand-only: MONEY. The community
 * roster is money-free by design (CR-8), so these are deliberately outside the
 * shared set. Anything else that appears on one roster and not the other is a
 * parity gap, not an exception.
 *
 * PAYLOAD sibling: `BRAND_ONLY_MONEY_FIELDS` in lib/org/roster-row.ts names the
 * same exception at the API level (`totalPaid` — CPM is derived from it, so it
 * is a column but not a field). Widening the exception means editing BOTH, and
 * the roster parity guard reads both rather than restating them.
 */
export const BRAND_ONLY_MONEY_COLUMNS = ["CPM", "Total Paid"] as const;

/** The minimum a row needs to take a place in the canonical ranking. */
export interface CanonicalRankRow {
  totalViews: number;
  videoCount: number;
  /**
   * ISO join date — the third tie-break. BOTH roster payloads carry it now:
   * the community roster gained `joinedAt` when the two payloads were
   * converged (lib/org/roster-row.ts), which is what made the ranking rule
   * genuinely shared. It stays optional so a caller that legitimately has no
   * membership (a bare metrics rollup) can still rank.
   */
  joinedAt?: string | null;
  /**
   * The member's user id — the FINAL, always-available tie-break. Two members
   * with equal views, equal videos and the same join instant used to fall back
   * to the caller's input order, which is not a guaranteed ordering across
   * surfaces (the brand table ranks the membership read's `joinedAt desc`
   * order; the community roster ranks its `creatorId asc` fan-out). Same
   * inputs must produce the same medals on both sides, so identity decides
   * last.
   */
  id?: string | null;
}

/**
 * Canonical ordering: total views desc, ties broken by videoCount desc, then
 * the earlier join date, then the member id (ascending, a stable identity
 * tie-break). Matches the long-standing brand program-leaderboard ordering, so
 * the rank badge a creator sees is stable regardless of which column/option
 * the roster is currently sorted by — AND identical on both surfaces for rows
 * that tie on every metric.
 */
export function compareCanonicalRank(
  a: CanonicalRankRow,
  b: CanonicalRankRow,
): number {
  if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
  if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
  const aJoin = a.joinedAt ? new Date(a.joinedAt).getTime() : null;
  const bJoin = b.joinedAt ? new Date(b.joinedAt).getTime() : null;
  if (
    aJoin !== null &&
    bJoin !== null &&
    !Number.isNaN(aJoin) &&
    !Number.isNaN(bJoin) &&
    aJoin !== bJoin
  ) {
    return aJoin - bJoin;
  }
  // Identity last: deterministic for fully-tied rows, on BOTH surfaces.
  if (a.id != null && b.id != null && a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

/**
 * Rank every row by {@link compareCanonicalRank}, 1-based. Non-mutating, and
 * `Array.prototype.sort` is stable, so equal rows keep the caller's order.
 */
export function rankByCanonicalOrder<T extends CanonicalRankRow>(
  rows: readonly T[],
): Array<T & { rank: number }> {
  return [...rows]
    .sort(compareCanonicalRank)
    .map((row, i) => ({ ...row, rank: i + 1 }));
}
