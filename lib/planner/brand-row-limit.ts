/**
 * Per-brand row-limit + "Show all" slicing for the planner (FIX 3).
 *
 * Each brand sub-group shows the first `ROW_LIMIT_PER_BRAND` rows by
 * default. If there are more, a dashed footer row appears with
 * "Show all (N)" — clicking expands the section to render every row.
 * The expansion state persists per `(phase, brandKey)` across polling
 * refreshes via `collapse-state.ts`.
 *
 * Placeholder rows (synthetic NOT_STARTED quota slots, see
 * `lib/planner/placeholder-rows.ts`) ALWAYS render — they're already
 * scoped to today only and represent unfilled commitments the user
 * should see at a glance. They're also excluded from the `N` total so
 * the link reads "Show all (real rows)" and not a confusing inflated
 * count.
 *
 * Pure module — no I/O, no React, no DOM. UI consumes
 * `sliceBrandPosts({ posts, isShowAll })`.
 */

import { isPlaceholderRow } from "./placeholder-rows";
import type { PlannerPost } from "./grouping";

export { ROW_LIMIT_PER_BRAND } from "./collapse-state";
import { ROW_LIMIT_PER_BRAND } from "./collapse-state";

export interface SliceArgs {
  /** The brand sub-group's posts, in render order (sortOrder DESC). */
  readonly posts: ReadonlyArray<PlannerPost>;
  /** Whether the user has clicked "Show all" for this section. */
  readonly isShowAll: boolean;
  /**
   * Rows that stay visible even past the limit, in their real order: the rows
   * the user added in this page session. Owner, 2026-10-23: "if I have show
   * less activated and add a new video it should still show the new video
   * row ... not hide it".
   */
  readonly keepVisible?: ReadonlySet<string>;
}

export interface SliceResult {
  /** The actual rows to render (placeholders + first N reals, or everything if expanded). */
  readonly visible: PlannerPost[];
  /** Real-row count (excludes placeholders). Drives the "Show all (N)" label. */
  readonly realCount: number;
  /** How many rows are hidden behind "Show all". Zero if the section fits in N. */
  readonly hiddenCount: number;
  /** True when the dashed "Show all (N)" / "Show less" footer should render. */
  readonly showLink: boolean;
}

/**
 * Slice a brand's posts list down to the visible window. Always returns
 * every placeholder first (they're synthetic NOT_STARTED slots the user
 * needs to see), then the first `ROW_LIMIT_PER_BRAND` real rows. If
 * `isShowAll` is true, returns every row.
 *
 * Render-order is preserved — caller is expected to have sorted by
 * sortOrder DESC already (see grouping.ts).
 */
export function sliceBrandPosts(args: SliceArgs): SliceResult {
  const placeholders: PlannerPost[] = [];
  const reals: PlannerPost[] = [];
  for (const p of args.posts) {
    if (isPlaceholderRow(p.id)) {
      placeholders.push(p);
    } else {
      reals.push(p);
    }
  }

  const realCount = reals.length;
  const overLimit = realCount > ROW_LIMIT_PER_BRAND;

  if (!overLimit || args.isShowAll) {
    return {
      visible: [...placeholders, ...reals],
      realCount,
      hiddenCount: 0,
      showLink: overLimit,
    };
  }

  const keep = args.keepVisible;
  const visibleReals = reals.filter(
    (p, i) => i < ROW_LIMIT_PER_BRAND || (keep?.has(p.id) ?? false),
  );
  const hiddenCount = realCount - visibleReals.length;
  return {
    visible: [...placeholders, ...visibleReals],
    realCount,
    hiddenCount,
    // Nothing left to reveal → no "Show all" that would do nothing.
    showLink: hiddenCount > 0,
  };
}
