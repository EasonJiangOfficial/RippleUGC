/**
 * The creator-roster SORT contract, shared by both roster surfaces.
 *
 * Owner's parity rule: "there should be the same options on all the
 * components". The brand roster is a sortable TABLE and the community roster is
 * a card grid with a <select>, so the CONTROL differs — but the option SET must
 * not. Before this module the brand table offered no name sort and the
 * community select offered no accounts / avg-views sort.
 *
 * Brand additionally offers "Rank" (the canonical views ranking its rank badges
 * render — the community grid has no rank badges, and its default order IS that
 * same views-desc ordering) and, behind `showEarnings`, Total Paid + CPM. Money
 * is brand-only BY DESIGN (the community roster is money-free, CR-8), so those
 * are deliberately NOT in the shared set.
 *
 * Pure data + one pure helper — no React, safe to import from either side.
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
