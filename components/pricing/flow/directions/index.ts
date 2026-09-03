/**
 * THREE VISUAL DIRECTIONS FOR ONE FLOW — and the seam that keeps them apart.
 *
 * Owner, 2026-09-03: *"for the design can you execute all 3 and i'll see which
 * one looks good in the end."*
 *
 * ═══ WHAT VARIES, AND WHAT ABSOLUTELY DOES NOT ═════════════════════════════
 * The ten questions, the recommender, the reveal's CONTENT, the store and the
 * "is the form complete" predicate are shared and exist ONCE. A direction may
 * only change the AMBIENCE: the thing painted behind the questions, and the
 * per-direction CSS keyed off `[data-flow-direction]` on the stage.
 *
 * ⛔ A direction may not change a question, a number, a control, or the DOM
 * order of anything a screen reader walks. If a direction ever needs one of
 * those, it is not a skin and this file is the wrong place for it.
 *
 * ═══ REMOVING TWO OF THESE IS DELETING TWO DIRECTORIES ═════════════════════
 * That is the whole reason for the shape. Each direction owns exactly one
 * folder beside this file, plus one clearly-fenced block in app/globals.css.
 * When the owner picks, the follow-up is: delete two folders, delete their two
 * CSS blocks, drop them from {@link FLOW_DIRECTIONS}, delete the `direction`
 * prop and the harness page. Nothing else untangles.
 *
 * ⚠️ EVERY DIRECTION IS DECORATION. All three render `aria-hidden`, behind the
 * content, carry no information of their own, and collapse to a single static
 * frame under `prefers-reduced-motion: reduce`. Two of them are also
 * progressive enhancements over the SAME static SVG fallback
 * (`FlowBackground` in ../screens.tsx), so a runtime with no canvas and no
 * WebGL still gets a designed background rather than an empty plate.
 */
import type { ComponentType } from "react";

import { SignalBackground } from "./signal/Background";
import { MorphBackground } from "./morph/Background";
import { FieldBackground } from "./field/Background";

export const FLOW_DIRECTIONS = ["signal", "morph", "field"] as const;
export type FlowDirection = (typeof FLOW_DIRECTIONS)[number];

/**
 * What a visitor who did not ask for a direction gets.
 *
 * `signal` — and it is the one I would ship if forced to choose. It is the
 * product's OWN motif (the impulse trace already on every question screen and
 * in the design spec) rather than a new metaphor; it is Canvas 2D with no
 * dependency and no bleeding-edge API, so it is the only one of the three with
 * no browser-support asterisk; and its cost scales with the answers rather
 * than with a particle count, so the busiest possible input is still cheap.
 */
export const DEFAULT_FLOW_DIRECTION: FlowDirection = "signal";

export function isFlowDirection(value: unknown): value is FlowDirection {
  return (
    typeof value === "string" &&
    (FLOW_DIRECTIONS as readonly string[]).includes(value)
  );
}

/** For the review harness's switcher. Dev-facing, so not in the catalogue. */
export const FLOW_DIRECTION_LABELS: Readonly<Record<FlowDirection, string>> =
  Object.freeze({
    signal: "A. The Signal",
    morph: "B. Cinematic Morph",
    field: "C. Generative Field",
  });

/** What every direction's background is handed. */
export interface FlowBackgroundProps {
  /** 0-1: the month the answers describe, against the slider's top end. */
  intensity: number;
  /** How much editing is in the mix, 0-1. Direction A adds a harmonic for it. */
  editing: number;
  /** How much boosting is in the mix, 0-1. */
  boosting: number;
  /** The screen showing, so a direction can react to WHERE the visitor is. */
  screenId: string;
  /** "01".."11" — the SAME string the ghost numeral shows. */
  stepLabel: string;
  isReveal: boolean;
}

const BACKGROUNDS: Readonly<
  Record<FlowDirection, ComponentType<FlowBackgroundProps>>
> = Object.freeze({
  signal: SignalBackground,
  morph: MorphBackground,
  field: FieldBackground,
});

export function flowBackgroundFor(
  direction: FlowDirection,
): ComponentType<FlowBackgroundProps> {
  return BACKGROUNDS[direction];
}
