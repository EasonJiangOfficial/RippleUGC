/**
 * Shared inspiration-grid sort keys.
 *
 * One language for Video Inspiration (`InspirationSection`) and the
 * "This campaign" tab on Inspiration & references. Do not add a second
 * set of labels or values.
 */
export type InspirationVideoSort = "recent" | "views";

export const INSPIRATION_VIDEO_SORTS = [
  { value: "recent", label: "Most Recent" },
  { value: "views", label: "Most Viewed" },
] as const satisfies ReadonlyArray<{
  value: InspirationVideoSort;
  label: string;
}>;

export interface InspirationSortableVideo {
  viewCount: number;
  postedAt: string;
  id?: string;
}

export function compareInspirationVideos(
  a: InspirationSortableVideo,
  b: InspirationSortableVideo,
  sortBy: InspirationVideoSort,
): number {
  switch (sortBy) {
    case "views": {
      if (a.viewCount !== b.viewCount) return b.viewCount - a.viewCount;
      break;
    }
    case "recent": {
      if (a.postedAt !== b.postedAt) return a.postedAt < b.postedAt ? 1 : -1;
      break;
    }
    default: {
      const _exhaustive: never = sortBy;
      return _exhaustive;
    }
  }
  if (a.id && b.id && a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

export function sortInspirationVideos<T extends InspirationSortableVideo>(
  videos: readonly T[],
  sortBy: InspirationVideoSort,
): T[] {
  return [...videos].sort((a, b) => compareInspirationVideos(a, b, sortBy));
}
