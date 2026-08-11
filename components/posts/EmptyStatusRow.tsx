"use client";

/**
 * EmptyStatusRow — the planner's "Add row" affordance, rendered inside the
 * section whose rows it adds to. (Component name retained for legacy import
 * sites; it used to live inside PostStatus sections.)
 *
 * Two variants:
 *   1. `variant="empty"` — section is empty. Reads "Add your first video".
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
   * the accessible name and test id say "Up next" rather than naming a creative
   * phase the flat view does not show. Omit in the phase-grouped view.
   *
   * The `phase` prop stays required and is still the phase the created row gets
   * (NOT_STARTED from the flat view); this only changes how the control is
   * NAMED, never what it does.
   */
  readonly section?: { readonly key: string; readonly label: string };
  /**
   * True while this button's draft POST is in flight. The click is debounced
   * upstream (PostPlannerTable keys in-flight adds by campaign+slot), so
   * without this the button looks inert on the second click of a
   * double-click. Disabling says "working", not "broken".
   */
}

export function emptyStatusRowLabel(
  _phase: CreativePhase,
  variant: EmptyStatusRowVariant,
): string {
  if (variant === "empty") return "Add your first video";
  return "Add row";
}

export function emptyStatusRowAriaLabel(
  phase: CreativePhase,
  sectionLabel?: string,
): string {
  return `Add row in ${sectionLabel ?? PHASE_PILL_STYLES[phase].label} section`;
}

/**
 * ⚠️ THIS BUTTON HAS NO `isPending`/`disabled` STATE, DELIBERATELY.
 *
 * It used to take `isPending` and set `disabled={isPending}` while an Add-row
 * POST was in flight. That is incompatible with what the owner actually asked
 * for (2026-08-10, verbatim): *"when u add a new ropw it shpuldnt trigger the
 * slideout the user should be able to add new roles back to back"* — a button
 * that disables itself for the duration of each request cannot be pressed
 * back to back.
 *
 * A Codex review found the prop had ALREADY been dead for a while: the
 * in-flight key gained a third part (the resolved timestamp, so consecutive
 * presses get distinct keys and both land) while the reader still probed the
 * old two-part key, so `addRowPending` was permanently false. Repairing the
 * key match would have "fixed" the guard into re-breaking the requirement.
 *
 * So the contract is deleted rather than restored. Double-fire protection now
 * lives entirely in that three-part key, which still de-dupes a genuine
 * double-fire (two events in one render resolve the SAME timestamp, hence the
 * same key). Feedback is the optimistic row, which appears immediately.
 *
 * Do not re-add a disabled state here without re-reading that requirement.
 * Guarded by `components/posts/__tests__/add-row-back-to-back.test.tsx`.
 */
export function EmptyStatusRow({
  phase,
  variant,
  onAdd,
  section,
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
      aria-label={ariaLabel}
      data-testid={
        variant === "empty"
          ? `empty-phase-row-${testKey}`
          : `add-post-footer-${testKey}`
      }
      className={`${
        variant === "empty"
          ? "w-full flex items-center gap-2 px-3 py-3 text-xs text-themed-dim hover:text-[var(--color-primary)] hover:bg-[var(--sel)] transition-colors border border-dashed border-themed rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          : "w-full flex items-center gap-2 px-3 py-2 text-xs text-themed-dim hover:text-[var(--color-primary)] hover:bg-[var(--sel)] transition-colors rounded-md border border-dashed border-themed/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      }`}
    >
      <Plus className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}
