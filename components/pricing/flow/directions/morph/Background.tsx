"use client";

/**
 * ═══ DIRECTION B — CINEMATIC MORPH ═════════════════════════════════════════
 *
 * The background is TYPE, not a graph: three ranks of the flow's own step
 * numerals, set enormous, blurred, and drifting at three different rates. The
 * page reads as a poster whose type has depth, and the sharp foreground
 * question sits on top of a soft, moving version of the same alphabet.
 *
 * ⚠️ THREE LAYERS, THREE RATES — 0.1 / 0.3 / 0.7, expressed as three
 * animation durations derived from ONE `--morph-period`. The far rank drifts
 * slowest and is blurred hardest; the near rank is fastest and sharpest. That
 * is the whole parallax: no scroll listener, no JS, three CSS animations.
 *
 * ⚠️ THE SHARED-ELEMENT MORPH ITSELF LIVES IN app/globals.css, not here. It is
 * `view-transition-name` on the active question plus a `@supports` guard, so a
 * browser without the View Transitions API (Firefox today) simply keeps the
 * existing slide-and-stagger and nothing is missing. A feature this decorative
 * must never be the reason a question fails to appear.
 *
 * ⛔ TRANSFORM AND OPACITY ONLY. `filter: blur()` is set ONCE as a static
 * value and is never animated - an animated blur is a per-frame raster and is
 * exactly the jank the /overdrive discipline forbids.
 *
 * ⚠️ IT IS DECORATION AND IT SAYS NOTHING. `aria-hidden`, `user-select: none`,
 * behind everything, and its ink is `--loud-text` at 7-9% - deliberately far
 * under any text-contrast floor, because nobody may mistake it for something
 * to read. The real step count is in each fieldset's accessible name and in
 * the visible rail.
 */
import type { FlowBackgroundProps } from "../index";

/** Back to front. `rate` is the share of the base drift speed. */
const RANKS = [
  { rate: "0.1", blur: 26, alpha: 0.07, size: "34vw", top: "4%" },
  { rate: "0.3", blur: 16, alpha: 0.08, size: "26vw", top: "38%" },
  { rate: "0.7", blur: 9, alpha: 0.09, size: "18vw", top: "68%" },
] as const;

export function MorphBackground({ intensity, stepLabel }: FlowBackgroundProps) {
  /*
   * ⛔ THE GLYPHS ARE THE STEP NUMERAL, NOT LETTERS FROM THE SCREEN'S NAME.
   * The first draft took three letters off the screen id and tiled them, which
   * on the UGC-deals question rendered "DEA" "DEA" "DEA" across a pricing page
   * and read as DEAD. Cropped words tile into other words; digits cannot.
   * They are also the SAME two characters the ghost numeral in the foreground
   * shows, so the background is a soft echo of the step rather than a second
   * unrelated motif.
   */
  const repeats = Math.round(3 + Math.max(0, Math.min(1, intensity)) * 5);
  const word = stepLabel;

  return (
    <div
      data-flow-field="morph"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 select-none overflow-hidden"
    >
      {RANKS.map((rank) => (
        <div
          key={rank.rate}
          data-morph-rank={rank.rate}
          className="absolute start-0 whitespace-nowrap font-[700] leading-none tracking-[-0.04em]"
          style={{
            top: rank.top,
            fontSize: rank.size,
            filter: `blur(${rank.blur}px)`,
            color: `color-mix(in srgb, var(--loud-text) ${Math.round(rank.alpha * 100)}%, transparent)`,
          }}
        >
          {/* Two copies back to back: the drift keyframe translates by exactly
              -50%, so the rank loops with no seam and no JS. */}
          {Array.from({ length: repeats * 2 }, (_, i) => (
            <span key={i} className="me-[0.25em] inline-block">
              {word}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
