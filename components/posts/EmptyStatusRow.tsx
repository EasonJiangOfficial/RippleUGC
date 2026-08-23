"use client";

/**
 * EmptyStatusRow — the planner's "Add row" affordance, rendered inside the
 * section whose rows it adds to. (Component name retained for legacy import
 * sites; it used to live inside PostStatus sections.)
 *
 * Two variants:
 *   1. `variant="empty"` — section is empty. Reads "Add your first row".
 *   2. `variant="footer"` — section has rows. Reads "Add row".
 *
 * WHY "row" AND NOT "post" (2026-08-09). The owner asked for this control by
 * name — "on the planner page what happened to add row button" — and a
 * planner row is not yet a post: it has no video and no targets, and it is
 * only a post once it is filled in. Naming the button after the thing it
 * actually creates is also what makes it findable.
 *
 * Click invokes onAdd(); copy is generic because the slideout doesn't
 * accept a phase prefill (new rows always land in NOT_STARTED).
 */

import { Plus } from "lucide-react";
import {
  type CreativePhase,
} from "@/lib/planner/creative-phase";
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";

export type EmptyStatusRowVariant = "empty" | "footer";

export interface EmptyStatusRowProps {
  readonly phase: CreativePhase;
  readonly variant: EmptyStatusRowVariant;
  readonly onAdd: () => void;
  /**
   * FLAT (date-grouped) planner only — the section this button sits under, so
   * the accessible name and test id say "Up next" rather than naming a
   * creative phase the flat view never shows. Omit in the phase-grouped view.
   *
   * The `phase` prop stays required and is still the phase the created row
   * gets (NOT_STARTED from the flat view); this only changes how the control
   * is NAMED, never what it does.
   */
  readonly section?: { readonly key: string; readonly label: string };
  /**
   * True while this button's draft POST is in flight. The click is debounced
   * upstream (PostPlannerTable keys in-flight adds by campaign+slot), so
   * without this the button looks inert on the second click of a
   * double-click. Disabling says "working", not "broken".
   */
  readonly isPending?: boolean;
}

export function emptyStatusRowLabel(
  _phase: CreativePhase,
  variant: EmptyStatusRowVariant,
): string {
  if (variant === "empty") return "Add your first row";
  return "Add row";
}

export function emptyStatusRowAriaLabel(
  phase: CreativePhase,
  sectionLabel?: string,
): string {
  return `Add row in ${sectionLabel ?? PHASE_PILL_STYLES[phase].label} section`;
}

export function EmptyStatusRow({
  phase,
  variant,
  onAdd,
  section,
  isPending = false,
}: EmptyStatusRowProps) {
  const label = emptyStatusRowLabel(phase, variant);
  const ariaLabel = emptyStatusRowAriaLabel(phase, section?.label);
  // Test id and accessible name key on the SECTION in the flat view; the
  // phase-grouped call sites pass no section and keep their old ids.
  const testKey = section?.key ?? phase;

  return (
    <button
      type="button"
      onClick={onAdd}
      disabled={isPending}
      aria-label={ariaLabel}
      aria-busy={isPending || undefined}
      data-testid={
        variant === "empty"
          ? `empty-phase-row-${testKey}`
          : `add-post-footer-${testKey}`
      }
      /* An EMPTY section has nothing to look at, so the control has to hold
         the space and keeps its dashed frame. A section that already has rows
         does not: the footer variant is one quiet line under a list that is
         already framed by its own hairlines, and six dashed rectangles on a
         six-group board were the loudest thing on the planner. */
      className={`${
        variant === "empty"
          ? "w-full flex min-h-11 items-center gap-2 px-2.5 py-2.5 text-[12px] text-themed-dim hover:text-[var(--link)] hover:bg-[var(--surface-hover)] transition-colors border border-dashed border-themed rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
          : "w-full flex min-h-11 sm:min-h-0 items-center gap-1.5 px-2.5 py-1.5 text-[12px] text-themed-dim hover:text-[var(--link)] hover:bg-[var(--surface-hover)] transition-colors rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
      }${isPending ? " opacity-60 cursor-wait" : ""}`}
    >
      <Plus className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}
