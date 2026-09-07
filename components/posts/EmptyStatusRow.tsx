"use client";

/**
 * EmptyStatusRow — the planner's ONE add-a-video affordance, rendered inside
 * the section whose rows it adds to. (Component name retained for legacy
 * import sites; it used to live inside PostStatus sections.)
 *
 * ═══ ONE CONTROL, ONE LOOK, ONE LABEL ══════════════════════════════════════
 * Owner, 2026-08-23: *"why are there 2 add video buttons"*, and earlier —
 * *"there are two different components for it I like the bigger one. The ad
 * video thing at the bottom of all the rows is too small. People won't be able
 * to see. Replace it with the bigger one That says 'add first video'. Also
 * replace 'add first video' with just 'add video'"*.
 *
 * So the `variant` split no longer decides the LOOK or the WORDS. Both read
 * "Add video" and both wear the dashed frame. It survives only to key the test
 * id, which distinguishes an empty section's control from a populated one's
 * and is read by the planner suite and the e2e spec.
 *
 * ⚠️ The dashed frame WAS trimmed back on purpose once — a footer note here
 * used to argue that "six dashed rectangles on a six-group board were the
 * loudest thing on the planner". The owner has now overruled that directly:
 * too quiet is worse than too loud when the control is the only way to add
 * work. Do not re-quiet it without asking him.
 *
 * COPY HISTORY — "row" WAS the label, and is not any more.
 *   2026-08-09: labelled "Add row". The owner asked for the control by that
 *   name ("on the planner page what happened to add row button"), and the
 *   argument was that a planner row is not yet a post — no video, no targets
 *   — so naming the button after the thing it creates made it findable.
 *   2026-08-23 — REVERSED by the owner: "you use the language 'new row' but
 *   no one knows what a row is". "row" is our word for the record, not the
 *   creator's word for the work. A creator plans VIDEOS. The internal names
 *   below (component, props, testids) still say row on purpose; only the
 *   words a creator reads changed.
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
  readonly isPending?: boolean;
}

/**
 * One label, both variants. `_variant` is kept in the signature so the call
 * sites and their tests do not all have to change with the copy.
 */
export function emptyStatusRowLabel(
  _phase: CreativePhase,
  _variant: EmptyStatusRowVariant,
): string {
  return "Add video";
}

export function emptyStatusRowAriaLabel(
  phase: CreativePhase,
  sectionLabel?: string,
): string {
  return `Add a video in ${sectionLabel ?? PHASE_PILL_STYLES[phase].label} section`;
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
      /* The dashed frame, in BOTH variants. It is the affordance the owner
         picked; a populated section's control is the one he could not see. */
      className={`w-full flex min-h-11 items-center gap-2 px-2.5 py-2.5 text-[12px] text-themed-dim hover:text-[var(--link)] hover:bg-[var(--surface-hover)] transition-colors border border-dashed border-themed rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]${
        isPending ? " opacity-60 cursor-wait" : ""
      }`}
    >
      <Plus className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}
