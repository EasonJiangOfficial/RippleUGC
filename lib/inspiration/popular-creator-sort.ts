/**
 * Client-side search + sort for the "Popular Creators" section
 * (components/inspiration/PopularCreatorsSection.tsx).
 *
 * WHY CLIENT-SIDE: the API returns the full admin-curated list for a niche
 * in one shot (small, curated — see lib/inspiration/popular-creators.ts's
 * `listPopularCreators` doc comment), so slicing/filtering/sorting it here
 * costs no extra round trip. This mirrors the exact idiom
 * lib/inspiration/creator-hub.ts already established for the admin "All
 * creators" hub (CREATOR_SORTS key/label pairs + a pure `sortCreators` with
 * a total-order tiebreak) — deliberately NOT a new pattern, just the same
 * one adapted to the smaller public `PopularCreatorCardData` shape (no
 * `lastScrapedAt`/`scrapeError`/admin-only fields here).
 *
 * Both functions are pure (no I/O) — safe to call on every render/memo.
 */

export interface PopularCreatorSearchable {
  id: string;
  username: string;
  displayName: string | null;
  followerCount: number | null;
  videoCount: number;
}

export const POPULAR_CREATOR_SORTS = [
  {
    key: "viral",
    label: "Most viral",
    hint: "Server-curated order — most-viewed creators first.",
  },
  {
    key: "followers",
    label: "Most followers",
    hint: "Highest follower count first.",
  },
  {
    key: "videos",
    label: "Most videos",
    hint: "Largest video catalog first.",
  },
  {
    key: "handle",
    label: "Handle (A–Z)",
    hint: "Alphabetical by @handle.",
  },
] as const;

export type PopularCreatorSortKey = (typeof POPULAR_CREATOR_SORTS)[number]["key"];

export const DEFAULT_POPULAR_CREATOR_SORT: PopularCreatorSortKey = "viral";

/** Type guard for a sort key arriving from anywhere untyped (e.g. a URL). */
export function isPopularCreatorSortKey(
  value: unknown,
): value is PopularCreatorSortKey {
  return POPULAR_CREATOR_SORTS.some((s) => s.key === value);
}

/**
 * Tiebreak used by every non-"viral" sort so the order is total and
 * therefore stable — without this, two creators sharing a follower/video
 * count would reshuffle between renders and pagination would show
 * inconsistent pages as the list re-sorts.
 */
function tiebreak<T extends { username: string; id: string }>(
  a: T,
  b: T,
): number {
  const byName = a.username.localeCompare(b.username);
  return byName !== 0 ? byName : a.id.localeCompare(b.id);
}

/**
 * Case-insensitive substring match against handle or display name. Returns
 * a NEW array (never mutates), matching every other rows-in/rows-out helper
 * in this module.
 */
export function filterPopularCreators<T extends PopularCreatorSearchable>(
  rows: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter(
    (r) =>
      r.username.toLowerCase().includes(q) ||
      (r.displayName ?? "").toLowerCase().includes(q),
  );
}

/**
 * Sorts rows by the given key. "viral" is a deliberate no-op: the server
 * already returns `maxVideoViews`-desc order (see `listPopularCreators`),
 * and this shape doesn't carry `maxVideoViews` to re-derive it from — so
 * "viral" just preserves whatever order the caller passed in. Every other
 * key applies a pure, stable, total-order sort so paginating never
 * reshuffles items between renders.
 */
export function sortPopularCreators<T extends PopularCreatorSearchable>(
  rows: readonly T[],
  key: PopularCreatorSortKey,
): T[] {
  const out = [...rows];
  switch (key) {
    case "viral":
      return out;
    case "followers":
      return out.sort(
        (a, b) =>
          (b.followerCount ?? -1) - (a.followerCount ?? -1) || tiebreak(a, b),
      );
    case "videos":
      return out.sort((a, b) => b.videoCount - a.videoCount || tiebreak(a, b));
    case "handle":
      return out.sort(tiebreak);
  }
}
