"use client";

/**
 * PhaseTag — a small, read-only status tag for a planner card (board and
 * calendar). Same label and colour source as the planner's interactive
 * StatusPicker pill (`PHASE_PILL_STYLES`), so a status reads the same in every
 * view. Use StatusPicker where the status is editable; this where it is not.
 */
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import type { CreativePhase } from "@/lib/planner/creative-phase";

export function PhaseTag({
  phase,
  className = "",
}: {
  readonly phase: CreativePhase;
  readonly className?: string;
}) {
  const style = PHASE_PILL_STYLES[phase] ?? PHASE_PILL_STYLES.NOT_STARTED;
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[10px] font-medium leading-4 ${style.className} ${className}`}
      data-testid={`phase-tag-${phase}`}
    >
      {style.label}
    </span>
  );
}
