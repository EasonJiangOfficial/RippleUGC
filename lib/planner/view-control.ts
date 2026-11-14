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
  return `Group and sort posts, currently ${summarizePlannerView(groupMode, sortMode)}`;
}

/**
 * Which board layout the Planner shows — a THIRD axis folded into this same
 * menu. Owner 2026-08-02: *"can you combine the views into the sort button as
 * another section in it"* — the standalone List/Calendar segmented control is
 * gone; picking a view is now a section in this menu, same as Group and Sort.
 *
 * Independent of Group/Sort: it swaps the whole board (row list vs. month
 * grid) rather than reordering rows within one, which is why it is a sibling
 * type here rather than a third value folded into either existing mode.
 */
export type PlannerView = "list" | "board" | "calendar";

/**
 * Board joined as the middle view (owner, 2026-11-14: *"Add a board view into
 * the planner"*). Order is the menu order: List, Board, Calendar.
 */
export const PLANNER_VIEWS: readonly PlannerView[] = ["list", "board", "calendar"];

export const PLANNER_VIEW_LABELS: Record<PlannerView, string> = {
  list: "List",
  board: "Board",
  calendar: "Calendar",
};

/** The page keeps the view in `?view=`; missing or unknown reads as List. */
export function parsePlannerView(raw: string | null | undefined): PlannerView {
  return (PLANNER_VIEWS as readonly string[]).includes(raw ?? "")
    ? (raw as PlannerView)
    : "list";
}

/**
 * The VISIBLE label on the three-axis trigger (List mode, inside
 * `PostPlannerTable`).
 *
 * It is deliberately STATIC. This used to be `summarizePlannerControl`, which
 * rendered the live state as the label — `"Flat · Newest · List"` — on the
 * theory that a summary hiding an axis makes it invisible until the menu is
 * opened. The owner rejected that: three stacked values read as a sentence
 * fragment, not a control, and the button's job is to say what it DOES.
 *
 * The state is not lost. It still reaches assistive tech verbatim through
 * `plannerControlLabel` below (the trigger's `aria-label`), and it is visible
 * on the checked rows the moment the menu opens. Only the resting glyph
 * changed.
 */
export const PLANNER_ORGANIZE_LABEL = "Organize";

/** Accessible name for the full three-axis trigger. */
export function plannerControlLabel(
  groupMode: PlannerGroupMode,
  sortMode: PlannerSortMode,
  view: PlannerView,
): string {
  return `${plannerViewControlLabel(groupMode, sortMode)}, view ${PLANNER_VIEW_LABELS[view]}`;
}

/**
 * Accessible name for the REDUCED trigger (Board and Calendar modes) —
 * Group/Sort don't apply to a board or a month grid, so only the view axis is
 * named.
 */
export function plannerViewOnlyLabel(view: PlannerView): string {
  return `Planner view, currently ${PLANNER_VIEW_LABELS[view]}`;
}
