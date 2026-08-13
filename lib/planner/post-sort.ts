/**
 * Pure sort logic for the post-planner rows.
 *
 * Three modes drive how rows are ordered WITHIN each (phase, brand) section:
 *  - "recent"   → scheduledAt DESC (newest first) — the default
 *  - "earliest" → scheduledAt ASC  (oldest first)
 *  - "custom"   → the manual drag-and-drop order: sortOrder DESC, tiebroken by
 *                 scheduledAt ASC (matches the server's
 *                 `orderBy: [{ sortOrder: "desc" }, { scheduledAt: "asc" }]`).
 *
 * Drag-to-reorder is only meaningful in "custom" mode; the table disables DnD
 * while a date sort is active. Kept pure (no React, no DOM) so it is trivially
 * unit-testable.
 */
export type PlannerSortMode = "recent" | "earliest" | "custom";

export const PLANNER_SORT_MODES: readonly PlannerSortMode[] = [
  "recent",
  "earliest",
  "custom",
];

export const PLANNER_SORT_LABELS: Record<PlannerSortMode, string> = {
  recent: "Most recent",
  earliest: "Earliest first",
  custom: "Custom order",
};

export const DEFAULT_PLANNER_SORT_MODE: PlannerSortMode = "recent";

const STORAGE_KEY = "planner:sortMode";

export function isPlannerSortMode(v: unknown): v is PlannerSortMode {
  return v === "recent" || v === "earliest" || v === "custom";
}

interface SortablePost {
  /** Stable unique id — final tiebreak so a full tie stays deterministic. */
  id: string;
  /** ISO datetime when the post publishes (may be missing on odd rows). */
  scheduledAt?: string | null;
  /** DnD-managed order (higher = top). */
  sortOrder?: number | null;
}

/** Parse scheduledAt → epoch ms, or null when absent/invalid. */
function parseTime(p: SortablePost): number | null {
  if (!p.scheduledAt) return null;
  const t = Date.parse(p.scheduledAt);
  return Number.isNaN(t) ? null : t;
}

/**
 * Compare two rows by time in the given direction. Rows with no valid
 * scheduledAt ALWAYS sort to the END (in both directions) — null-handling is
 * kept separate from the direction so it never flips.
 */
function compareTime(
  a: SortablePost,
  b: SortablePost,
  dir: "asc" | "desc",
): number {
  const ta = parseTime(a);
  const tb = parseTime(b);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return dir === "asc" ? ta - tb : tb - ta;
}

/**
 * Return a NEW array sorted for `mode` — the input is never mutated. Array.sort
 * is stable (ES2019+), so equal keys keep their incoming (server) order.
 * Placeholder/backlog rows carry a scheduledAt (anchored to the campaign), so
 * they order naturally by date alongside real rows.
 */
export function sortPostsForMode<T extends SortablePost>(
  posts: readonly T[],
  mode: PlannerSortMode,
): T[] {
  const out = posts.slice();
  if (mode === "custom") {
    out.sort((a, b) => {
      const so = (b.sortOrder ?? 0) - (a.sortOrder ?? 0);
      if (so !== 0) return so;
      const t = compareTime(a, b, "asc");
      if (t !== 0) return t;
      // Hardening #9 — sortOrder AND scheduledAt can both legitimately
      // tie (duplicate sortOrders are an accepted transient; identical
      // scheduledAt slots are normal). Array.sort is stable but that only
      // preserves incoming order, which isn't itself guaranteed stable
      // across polls unless the server orderBy is also deterministic
      // (it now is — see app/api/posts/route.ts). Add an `id` tiebreak
      // so a full tie sorts the same way every time here too.
      return a.id.localeCompare(b.id);
    });
    return out;
  }
  out.sort((a, b) => compareTime(a, b, mode === "earliest" ? "asc" : "desc"));
  return out;
}

/** Read the persisted sort mode (safe default "recent"); SSR-safe. */
export function readPlannerSortMode(): PlannerSortMode {
  if (typeof window === "undefined") return DEFAULT_PLANNER_SORT_MODE;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isPlannerSortMode(raw) ? raw : DEFAULT_PLANNER_SORT_MODE;
  } catch {
    return DEFAULT_PLANNER_SORT_MODE;
  }
}

/** Persist the chosen sort mode; best-effort (ignores storage errors). */
export function writePlannerSortMode(mode: PlannerSortMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* private mode / quota — non-fatal */
  }
}
