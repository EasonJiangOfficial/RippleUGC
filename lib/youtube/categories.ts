/**
 * Curated YouTube videoCategory ids — the single source of truth shared by
 * the planner UI (YouTubePostSettings) and the posts API server validation.
 *
 * The full YouTube list has 30+ entries; this subset covers what UGC
 * creators realistically pick. Ids are the stable YouTube Data API
 * videoCategory ids.
 *
 * This module is intentionally framework-free (no "use client", no React)
 * so it can be imported by both client components and server API routes
 * without bundling UI code into route handlers.
 */
export const YOUTUBE_CATEGORIES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "22", label: "People & Blogs" },
  { id: "24", label: "Entertainment" },
  { id: "23", label: "Comedy" },
  { id: "26", label: "Howto & Style" },
  { id: "10", label: "Music" },
  { id: "20", label: "Gaming" },
  { id: "17", label: "Sports" },
  { id: "28", label: "Science & Technology" },
  { id: "27", label: "Education" },
  { id: "1", label: "Film & Animation" },
];

/** Set of allowed videoCategory ids — for O(1) server-side validation. */
export const YOUTUBE_CATEGORY_IDS: ReadonlySet<string> = new Set(
  YOUTUBE_CATEGORIES.map((c) => c.id),
);

/**
 * Default category id used when the user makes no explicit choice.
 *
 * YouTube category 24 = Entertainment. Picked as the default for UGC
 * creator content because most short-form creator videos read as
 * "entertainment" to viewers + the YouTube algorithm. The user can
 * still change this per-post via the planner dropdown. See
 * `YOUTUBE_CATEGORIES` above for the full id-to-name map.
 */
export const DEFAULT_YOUTUBE_CATEGORY_ID = "24"; // Entertainment

/** Returns true if `id` is one of the curated, allowed YouTube categories. */
export function isValidYouTubeCategoryId(id: string): boolean {
  return YOUTUBE_CATEGORY_IDS.has(id);
}
