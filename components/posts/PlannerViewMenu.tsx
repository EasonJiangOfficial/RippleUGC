"use client";

/**
 * The planner's combined view-control menu — trigger + Radix dropdown content.
 *
 * Owner 2026-08-02, twice:
 *   1. "combine [Group + Sort], have a custom selector menu component instead
 *      of the native dropdowns" → `lib/planner/view-control.ts` + this menu's
 *      Group/Sort sections.
 *   2. "can you combine the views into the sort button as another section in
 *      it" → the standalone List/Calendar segmented control is gone; View is
 *      now a third section here.
 *
 * ONE component, two call sites, because the View axis has to survive a
 * remount the other two don't:
 *   - `PostPlannerTable` renders it with all three axes live — List mode, so
 *     Group/Sort/View are all meaningful and all visible together.
 *   - `app/posts/create/page.tsx` renders it for the Board and Calendar views
 *     with ONLY the View section (`groupMode`/`sortMode` omitted): Group/Sort
 *     have no meaning against a board or a month grid, but the control is the
 *     only way back to List, so it has to exist there too — the SAME control,
 *     reduced, not a second hand-rolled one. Its trigger sits at the right end
 *     of the first toolbar row in all three views (2026-11-14).
 *
 * Reuses the existing Radix `DropdownMenu` primitives (components/shadcn) —
 * same roles, roving-focus keyboard model, Escape/outside-click handling the
 * Group & Sort menu already had. No new dropdown built.
 */
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu";
import {
  PLANNER_GROUP_LABELS,
  PLANNER_GROUP_MODES,
  type PlannerGroupMode,
} from "@/lib/planner/group-mode";
import {
  PLANNER_SORT_LABELS,
  PLANNER_SORT_MODES,
  type PlannerSortMode,
} from "@/lib/planner/post-sort";
import {
  PLANNER_VIEW_LABELS,
  PLANNER_VIEWS,
  PLANNER_ORGANIZE_LABEL,
  plannerControlLabel,
  plannerViewOnlyLabel,
  type PlannerView,
} from "@/lib/planner/view-control";

export interface PlannerViewMenuProps {
  readonly view: PlannerView;
  readonly onViewChange: (next: PlannerView) => void;
  /**
   * Omit all four of these to render the View-ONLY reduced form (Board and
   * Calendar modes, where Group/Sort don't apply). Pass all four for the full form.
   */
  readonly groupMode?: PlannerGroupMode;
  readonly onGroupModeChange?: (next: PlannerGroupMode) => void;
  readonly sortMode?: PlannerSortMode;
  readonly onSortModeChange?: (next: PlannerSortMode) => void;
}

export function PlannerViewMenu({
  view,
  onViewChange,
  groupMode,
  onGroupModeChange,
  sortMode,
  onSortModeChange,
}: PlannerViewMenuProps) {
  const hasGroupSort =
    groupMode !== undefined &&
    onGroupModeChange !== undefined &&
    sortMode !== undefined &&
    onSortModeChange !== undefined;

  const label = hasGroupSort ? PLANNER_ORGANIZE_LABEL : PLANNER_VIEW_LABELS[view];
  const ariaLabel = hasGroupSort
    ? plannerControlLabel(groupMode, sortMode, view)
    : plannerViewOnlyLabel(view);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          data-testid="planner-view-control"
          className="group/view inline-flex min-w-0 items-center gap-1.5 rounded-xl border border-themed bg-[var(--surface-secondary)] px-2.5 py-2 text-sm text-themed transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] data-[state=open]:bg-[var(--surface-hover)]"
        >
          <SlidersHorizontal
            className="h-4 w-4 shrink-0 text-themed-dim"
            aria-hidden
          />
          <span className="truncate tabular-nums">{label}</span>
          <ChevronDown
            className="h-3.5 w-3.5 shrink-0 text-themed-dim transition-transform group-data-[state=open]/view:rotate-180"
            aria-hidden
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52 surface-card border-themed text-themed"
      >
        {hasGroupSort && (
          <>
            <DropdownMenuLabel className="text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
              Group
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={groupMode}
              onValueChange={(v) => onGroupModeChange(v as PlannerGroupMode)}
            >
              {PLANNER_GROUP_MODES.map((m) => (
                <DropdownMenuRadioItem key={m} value={m}>
                  {PLANNER_GROUP_LABELS[m]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator className="bg-[var(--surface-secondary)]" />
            <DropdownMenuLabel className="text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
              Sort
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={sortMode}
              onValueChange={(v) => onSortModeChange(v as PlannerSortMode)}
            >
              {PLANNER_SORT_MODES.map((m) => (
                <DropdownMenuRadioItem key={m} value={m}>
                  {PLANNER_SORT_LABELS[m]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator className="bg-[var(--surface-secondary)]" />
          </>
        )}
        <DropdownMenuLabel className="text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
          View
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={view}
          onValueChange={(v) => onViewChange(v as PlannerView)}
        >
          {PLANNER_VIEWS.map((v) => (
            <DropdownMenuRadioItem key={v} value={v}>
              {PLANNER_VIEW_LABELS[v]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
