"use client";

/**
 * EmptyStatusRow — Notion-style placeholder/quick-add affordance shown
 * inside a creative-phase section. (Component name retained for legacy
 * import sites; it used to live inside PostStatus sections.)
 *
 * Two variants:
 *   1. `variant="empty"` — section is empty. Reads "Add your first post".
 *   2. `variant="footer"` — section has posts. Reads "Add a new post".
 *
 * Click invokes onAdd(); copy is generic because the slideout doesn't
 * accept a phase prefill (new posts always land in NOT_STARTED).
 */

import { Plus } from "lucide-react";
import {
  PHASE_PILL_STYLES,
  type CreativePhase,
} from "@/lib/planner/creative-phase";

export type EmptyStatusRowVariant = "empty" | "footer";

export interface EmptyStatusRowProps {
  readonly phase: CreativePhase;
  readonly variant: EmptyStatusRowVariant;
  readonly onAdd: () => void;
  /**
   * FLAT (date-grouped) planner only — the section this button sits under, so
   * the accessible name and test id say "Up next" rather than naming a creative
   * phase the flat view does not show. Omit in the phase-grouped view.
   *
   * The `phase` prop stays required and is still the phase the created row gets
   * (NOT_STARTED from the flat view); this only changes how the control is
   * NAMED, never what it does.
   */
  readonly section?: { readonly key: string; readonly label: string };
}

export function emptyStatusRowLabel(
  _phase: CreativePhase,
  variant: EmptyStatusRowVariant,
): string {
  if (variant === "empty") return "Add your first post";
  return "Add a new post";
}

export function emptyStatusRowAriaLabel(
  phase: CreativePhase,
  sectionLabel?: string,
): string {
  return `Add new post in ${sectionLabel ?? PHASE_PILL_STYLES[phase].label} section`;
}

export function EmptyStatusRow({
  phase,
  variant,
  onAdd,
  section,
}: EmptyStatusRowProps) {
  const label = emptyStatusRowLabel(phase, variant);
  const ariaLabel = emptyStatusRowAriaLabel(phase, section?.label);
  const testKey = section?.key ?? phase;

  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={ariaLabel}
      data-testid={
        variant === "empty"
          ? `empty-phase-row-${testKey}`
          : `add-post-footer-${testKey}`
      }
      className={
        variant === "empty"
          ? "w-full flex items-center gap-2 px-3 py-3 text-xs text-themed-dim hover:text-[var(--color-primary)] hover:bg-[var(--sel)] transition-colors border border-dashed border-themed rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          : "w-full flex items-center gap-2 px-3 py-2 text-xs text-themed-dim hover:text-[var(--color-primary)] hover:bg-[var(--sel)] transition-colors rounded-md border border-dashed border-themed/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      }
    >
      <Plus className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}
