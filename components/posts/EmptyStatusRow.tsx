"use client";

/**
 * EmptyStatusRow — Notion-style placeholder/quick-add affordance shown
 * inside a status section.
 *
 * Two usages drive the same component:
 *
 *  1. Section is empty (zero posts in this status) — render with
 *     `variant="empty"`. The row sits alone inside the section and reads
 *     "Add your first post".
 *
 *  2. Section has posts — render with `variant="footer"` at the bottom of
 *     the section. Reads "Add a new post" so users always have a
 *     quick-add entry per status without scrolling.
 *
 * Both variants:
 *   - Render as a real <button> so keyboard nav (Tab / Enter / Space)
 *     activates them.
 *   - Carry an aria-label "Add new post in {status label} section" so
 *     screen-reader users keep section context after Tab-navigating in.
 *     The aria-label deliberately does NOT promise status prefill — the
 *     slideout always creates posts in SCHEDULED status.
 *   - Click → invokes onAdd() which the parent wires to the existing
 *     PlannerSlideout flow (no campaign or status pre-seeded; the user
 *     picks both inside the slideout).
 *
 * Visual model (intentionally quiet — dim text, dashed border, plus icon)
 * so the row reads as "placeholder" rather than a real row.
 *
 * Copy rationale: prior iterations used "Add a post to {status}" but that
 * promised status prefill the slideout doesn't (yet) support. Generic copy
 * keeps the click behavior honest.
 */

import { Plus } from "lucide-react";
import type { PostStatus } from "@/lib/planner/grouping";
import { STATUS_PILL_STYLES } from "@/lib/planner/grouping";

export type EmptyStatusRowVariant = "empty" | "footer";

export interface EmptyStatusRowProps {
  readonly status: PostStatus;
  readonly variant: EmptyStatusRowVariant;
  readonly onAdd: () => void;
}

/**
 * Pure label-builder — exported so the strings are independently testable
 * without rendering the React component (matches the node-only vitest env).
 *
 * Visible copy is deliberately generic ("Add a new post" / "Add your first
 * post") rather than "Add a post to {status}". The slideout doesn't yet
 * accept a status prefill — new posts always land in SCHEDULED — so a
 * "Add a post to Failed" label would be a lie. We still surface section
 * context via the aria-label so screen-reader users know which section
 * the affordance belongs to.
 */
export function emptyStatusRowLabel(
  _status: PostStatus,
  variant: EmptyStatusRowVariant,
): string {
  if (variant === "empty") return "Add your first post";
  return "Add a new post";
}

/**
 * Pure aria-label builder — names the section the row sits in so
 * screen-reader users keep context after Tab-navigating into the row.
 * "to" reads as "in" semantically; we phrase it as "Add new post to
 * {section label} section" to make the section-affordance relationship
 * unambiguous.
 */
export function emptyStatusRowAriaLabel(status: PostStatus): string {
  return `Add new post in ${STATUS_PILL_STYLES[status].label} section`;
}

export function EmptyStatusRow({ status, variant, onAdd }: EmptyStatusRowProps) {
  const label = emptyStatusRowLabel(status, variant);
  const ariaLabel = emptyStatusRowAriaLabel(status);

  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={ariaLabel}
      data-testid={
        variant === "empty"
          ? `empty-status-row-${status}`
          : `add-post-footer-${status}`
      }
      className={
        variant === "empty"
          ? // Standalone placeholder — quiet card with dashed border.
            "w-full flex items-center gap-2 px-3 py-3 text-xs text-themed-dim hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-600/5 transition-colors border border-dashed border-themed rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
          : // Footer under existing posts — sits below the last brand table
            // within the section. Lower visual weight than a real row.
            "w-full flex items-center gap-2 px-3 py-2 text-xs text-themed-dim hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-600/5 transition-colors rounded-md border border-dashed border-themed/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
      }
    >
      <Plus className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}
