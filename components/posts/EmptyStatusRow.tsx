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
}

export function emptyStatusRowLabel(
  _phase: CreativePhase,
  variant: EmptyStatusRowVariant,
): string {
  if (variant === "empty") return "Add your first post";
  return "Add a new post";
}

export function emptyStatusRowAriaLabel(phase: CreativePhase): string {
  return `Add new post in ${PHASE_PILL_STYLES[phase].label} section`;
}

export function EmptyStatusRow({ phase, variant, onAdd }: EmptyStatusRowProps) {
  const label = emptyStatusRowLabel(phase, variant);
  const ariaLabel = emptyStatusRowAriaLabel(phase);

  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={ariaLabel}
      data-testid={
        variant === "empty"
          ? `empty-phase-row-${phase}`
          : `add-post-footer-${phase}`
      }
      className={
        variant === "empty"
          ? "w-full flex items-center gap-2 px-3 py-3 text-xs text-themed-dim hover:text-[var(--link)] dark:hover:text-[var(--link)] hover:bg-[color-mix(in_srgb,var(--link)_5%,transparent)] transition-colors border border-dashed border-themed rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--focus)_60%,transparent)]"
          : "w-full flex items-center gap-2 px-3 py-2 text-xs text-themed-dim hover:text-[var(--link)] dark:hover:text-[var(--link)] hover:bg-[color-mix(in_srgb,var(--link)_5%,transparent)] transition-colors rounded-md border border-dashed border-themed/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--focus)_60%,transparent)]"
      }
    >
      <Plus className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}
