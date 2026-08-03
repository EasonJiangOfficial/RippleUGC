/**
 * The planner toolbar's combined "Group & sort" control — pure label logic.
 *
 * The toolbar used to carry TWO native `<select>`s side by side (grouping and
 * sort) eating ~19rem plus two icons. Owner 2026-08-02: *"on the plan tab can
 * you combine these two things and make it compact, have a custom selector
 * menu component instead of the native dropdowns"*. One Radix dropdown-menu now
 * sets both axes, and its trigger shows this summary.
 *
 * Deliberately pure and separate from group-mode.ts / post-sort.ts: those two
 * own the MODES, their storage keys and their long-form labels (which the menu
 * still uses for the options themselves). This module owns only the SHORT
 * forms the compact trigger needs, so the modes stay single-sourced and this
 * is unit-testable without a DOM.
 */
import type { PlannerGroupMode } from "@/lib/planner/group-mode";
import type { PlannerSortMode } from "@/lib/planner/post-sort";

/** Short trigger-only forms. The menu options keep the long labels. */
export const PLANNER_GROUP_SHORT_LABELS: Record<PlannerGroupMode, string> = {
  none: "Flat",
  phase: "By phase",
};

export const PLANNER_SORT_SHORT_LABELS: Record<PlannerSortMode, string> = {
  recent: "Newest",
  earliest: "Oldest",
  custom: "Custom",
};

/** Separator between the two axes on the trigger. */
export const PLANNER_VIEW_SUMMARY_SEPARATOR = " · ";

/**
 * The compact one-line summary of BOTH axes, e.g. `"Flat · Newest"`.
 *
 * Always names both axes — a summary that hid the default ("Newest" alone)
 * would make the grouping axis invisible until you opened the menu, which is
 * the discoverability problem the two selects at least did not have.
 */
export function summarizePlannerView(
  groupMode: PlannerGroupMode,
  sortMode: PlannerSortMode,
): string {
  return [
    PLANNER_GROUP_SHORT_LABELS[groupMode],
    PLANNER_SORT_SHORT_LABELS[sortMode],
  ].join(PLANNER_VIEW_SUMMARY_SEPARATOR);
}

/** Accessible name for the combined trigger — states both current values. */
export function plannerViewControlLabel(
  groupMode: PlannerGroupMode,
  sortMode: PlannerSortMode,
): string {
  return `Group and sort posts — currently ${summarizePlannerView(groupMode, sortMode)}`;
}
