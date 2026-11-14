"use client";

/**
 * The planner's Group & Sort menu — trigger + Radix dropdown content.
 *
 * Owner 2026-08-02: "combine [Group + Sort], have a custom selector menu
 * component instead of the native dropdowns" → `lib/planner/view-control.ts`
 * + this menu.
 *
 * ⛔ IT HAS NO VIEW SECTION (owner, 2026-11-14): *"The calendar and the board
 * view should show up in this navbar. It shouldn't be hidden Then remove it
 * from the organizing orgnaize button"*. List / Board / Calendar are tabs on
 * the Auto Poster page now. This menu renders in List only (inside
 * `PostPlannerTable`); Board and Calendar have no Organize button.
 *
 * Reuses the existing Radix `DropdownMenu` primitives (components/shadcn) —
 * same roles, roving-focus keyboard model, Escape/outside-click handling.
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
  PLANNER_ORGANIZE_LABEL,
  plannerViewControlLabel,
} from "@/lib/planner/view-control";

export interface PlannerViewMenuProps {
  readonly groupMode: PlannerGroupMode;
  readonly onGroupModeChange: (next: PlannerGroupMode) => void;
  readonly sortMode: PlannerSortMode;
  readonly onSortModeChange: (next: PlannerSortMode) => void;
}

export function PlannerViewMenu({
  groupMode,
  onGroupModeChange,
  sortMode,
  onSortModeChange,
}: PlannerViewMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={plannerViewControlLabel(groupMode, sortMode)}
          data-testid="planner-view-control"
          className="group/view inline-flex min-w-0 items-center gap-1.5 rounded-xl border border-themed bg-[var(--surface-secondary)] px-2.5 py-2 text-sm text-themed transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] data-[state=open]:bg-[var(--surface-hover)]"
        >
          <SlidersHorizontal
            className="h-4 w-4 shrink-0 text-themed-dim"
            aria-hidden
          />
          <span className="truncate tabular-nums">{PLANNER_ORGANIZE_LABEL}</span>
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
