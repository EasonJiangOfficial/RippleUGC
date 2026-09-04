/**
 * LIGHT FROM ABOVE — the schedule for the ribbon section's water.
 *
 * Owner, 2026-09-04: *"Also for the ribbon section, I feel like the phone in
 * the ribbon looks 3D but the background is a completely flat color. What do
 * you think could make this section look better?"* — and, choosing between two
 * offers: *"Light from above. Soft light shafts fall from the top and fade as
 * you go deeper. Slow caustic light patterns drift across the water. A few
 * small motes and bubbles float, moving a little with scroll. All of this
 * lives in the ribbon's existing WebGL layer, so it costs nothing new. The 3D
 * phone then sits in a space with scale and air, and the ribbon reads as
 * wrapping through real water."*
 *
 * This module is the arithmetic only. The painting is an extra pass inside the
 * FAR half's existing WebGL context (`brand-ribbon-helix.ts`) — no new canvas
 * and no new context, because the page already sits near Chrome's cap on live
 * contexts and the hero's water is what gets evicted when it is crossed.
 *
 * ═══ THE TWO SEAMS DECIDE THE SHAPE OF EVERYTHING HERE ═════════════════════
 * The ribbon frame is handed a FLAT colour at both ends and has to hand one
 * back: the word stack above floods the viewport with Klein, and `CheckerFlip`
 * below opens its first pinned frame on `--landing-deep`. `ribbonDepthMix` is
 * exact at both ends for that reason, and so is this: `lightEnvelope` is
 * EXACTLY zero at progress 0 and at progress 1, not merely small. Anything
 * that lifts the last frame off `--landing-deep` by one level is a full-width
 * step at a hand-off, which is the class of bug the depth lane already paid
 * for once (commit ae8e55630).
 *
 * ═══ DEPTH IS THE SAME DEPTH THE COLOUR USES ═══════════════════════════════
 * Every scale below is a function of `ribbonDepthMix(progress)` — the value the
 * frame's background already mixes on — so the light and the water darken
 * together instead of drifting apart. At the top of the section there is more
 * light than at the bottom, and that has to be obvious in a capture.
 */

import { ribbonDepthMix } from "./brand-ribbon-depth";

/** Progress spent fading the whole layer up from the word stack's flat Klein. */
export const LIGHT_FADE_IN = 0.08;
/** Progress spent fading it back out so the checker opens on flat deep water. */
export const LIGHT_FADE_OUT = 0.06;

/**
 * How much of the frame's height the particles travel across the whole track,
 * before the per-particle depth factor. The track is 300svh over a 100svh
 * frame, so the visitor scrolls two frame heights; a particle at the near
 * layer therefore rises about 0.7 of a frame, which reads as sinking past it.
 */
export const PARTICLE_SCROLL_SPAN = 2;

/** Particles in the pass. The brief's range is 90 to 120. */
export const PARTICLE_COUNT = 104;
/** Of those, the soft rising bubbles. The rest are motes. */
export const BUBBLE_COUNT = 16;

/**
 * Peak lift over the ground, as a fraction of white.
 *
 * ⚠️ THESE WERE RAISED ON 2026-09-04 AND THE REASON IS NOT TASTE. At the first
 * pass a beam peaked 6.6 to 8.6% of white over the ground on the y=120 scan of
 * a 1440 frame, which clears an arithmetic threshold and still fails a person:
 * the read was one soft haze along the top edge, no beam separable from its
 * neighbour, and the caustic net invisible at a glance. Measured after, same
 * scan, same page: six beams at 17.0 to 22.9% over a floor that is still the
 * bare ground, and caustic ribs at 8.3% (p90 10.2%). The ceiling is 28%,
 * because past that the top of the frame washes out and stops being water.
 */
export const SHAFT_PEAK = 0.32;
export const CAUSTIC_PEAK = 0.17;
/** Peak darkening at the frame's corners. */
export const VIGNETTE_PEAK = 0.1;

/** How far the light colour is pulled off pure white toward the water. */
export const TINT_TOWARD_WATER = 0.12;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Hermite, the same curve the shaders use, so JS and GLSL agree. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * The whole layer's opacity across the track: 0 at both ends, 1 in the middle.
 *
 * ⛔ THE ENDPOINTS ARE EXACT AND THAT IS THE CONTRACT, NOT A ROUNDING. See the
 * seam note at the top of this file.
 */
export function lightEnvelope(progress: number): number {
  const p = clamp01(progress);
  return (
    smoothstep(0, LIGHT_FADE_IN, p) * smoothstep(0, LIGHT_FADE_OUT, 1 - p)
  );
}

/** Depth for a scroll position: the same mix the frame's colour runs on. */
export function lightDepth(progress: number): number {
  return ribbonDepthMix(progress);
}

/** Shaft length as a fraction of its surface length. 1 at the top, 0.4 deep. */
export function shaftReach(depth: number): number {
  return 1 - 0.6 * clamp01(depth);
}

/** Shaft brightness. Half as bright at the bottom of the section. */
export function shaftIntensity(depth: number): number {
  return 1 - 0.5 * clamp01(depth);
}

/** Caustics are a surface effect; almost nothing of them survives the descent. */
export function causticIntensity(depth: number): number {
  return 1 - 0.92 * clamp01(depth);
}

/** Motes and bubbles dim with depth, but never all the way out. */
export function moteBrightness(depth: number): number {
  return 1 - 0.5 * clamp01(depth);
}

/**
 * Scroll coupling for a particle on layer `layer` (0 far, 1 near): the share of
 * the scroll it travels UP the frame while the page goes DOWN. Nearer things
 * move more, which is the whole of the parallax.
 */
export function particleParallax(layer: number): number {
  return 0.15 + 0.2 * clamp01(layer);
}

/**
 * Near things are bigger, brighter and faster; far things are none of those.
 *
 * ⚠️ THE FLOOR IS 0.8 AND IT IS A SIZE FLOOR, not a taste one. This value
 * multiplies `gl_PointSize`, so at the old 0.45 a bubble authored at 8px
 * rendered 3.6px on the far layer: a speck, at the size the brief calls for a
 * legible bubble. The layers still separate by size, sway and parallax; they
 * just no longer separate by "visible" and "not".
 */
export function layerScale(layer: number): number {
  return 0.8 + 0.3 * clamp01(layer);
}

export type Shaft = {
  /** Centre at the top edge, as a fraction of the frame's width. */
  readonly cx: number;
  /** Lean off vertical, degrees. All the same sign: one sun, one direction. */
  readonly leanDeg: number;
  /** Width across the beam in CSS px at a 1440 frame; scales with the width. */
  readonly widthPx: number;
  /** Fraction of the frame's height the beam is gone by, at depth 0. */
  readonly end: number;
  /** Seconds for one sway. */
  readonly swayPeriod: number;
  /** Sway offset, fraction of the frame's width. */
  readonly swayAmp: number;
  /** Radians of phase, so no two beams breathe together. */
  readonly phase: number;
};

/**
 * Six beams. Widths, leans and reaches are varied by hand rather than
 * generated: a beam every `width/6` with the same width reads as a pattern,
 * and the whole point is that it must not read as stripes.
 *
 * ⚠️ `widthPx` IS THE WIDTH AT THE TOP EDGE, NOT THE AVERAGE, and it was
 * roughly halved on 2026-09-04. The first pass started every beam 96 to 236px
 * wide and spread it by only 1.9x over the whole descent, so six beams 245px
 * apart overlapped from the top edge down and merged into one band of haze.
 * The separation existed in the arithmetic and not in the picture. Starting
 * narrow and spreading hard (see `1.0 + yt * 1.8` in the shader) is what makes
 * each one read as a cone from a single sun instead of a wash.
 */
export const SHAFTS: readonly Shaft[] = [
  { cx: 0.07, leanDeg: 6.5, widthPx: 92, end: 0.62, swayPeriod: 11.5, swayAmp: 0.011, phase: 0.0 },
  { cx: 0.24, leanDeg: 9.0, widthPx: 58, end: 0.61, swayPeriod: 9.4, swayAmp: 0.015, phase: 1.9 },
  { cx: 0.41, leanDeg: 4.5, widthPx: 128, end: 0.7, swayPeriod: 13.6, swayAmp: 0.008, phase: 3.4 },
  { cx: 0.6, leanDeg: 11.0, widthPx: 70, end: 0.63, swayPeriod: 10.2, swayAmp: 0.014, phase: 5.1 },
  { cx: 0.78, leanDeg: 7.5, widthPx: 108, end: 0.67, swayPeriod: 12.8, swayAmp: 0.009, phase: 2.6 },
  { cx: 0.93, leanDeg: 5.5, widthPx: 64, end: 0.6, swayPeriod: 10.9, swayAmp: 0.012, phase: 4.4 },
];

/** Deterministic, so a capture at one scroll position is the same every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One interleaved buffer for the point pass: `x, y, layer, sizePx, kind` per
 * particle, where kind is 0 for a mote and 1 for a bubble. Built once, never
 * per frame — the shader does all the motion.
 */
export function buildParticles(
  count = PARTICLE_COUNT,
  bubbles = BUBBLE_COUNT,
  seed = 0x1bb0,
): Float32Array {
  const rnd = mulberry32(seed);
  const data = new Float32Array(count * 5);
  for (let i = 0; i < count; i++) {
    const bubble = i < bubbles;
    const layer = rnd();
    data[i * 5] = rnd();
    data[i * 5 + 1] = rnd();
    data[i * 5 + 2] = layer;
    /* Authored so that AFTER `layerScale` (0.8 to 1.1) a bubble lands at 6 to
       10 CSS px and a mote at 1.5 to 3, which are the sizes the brief names on
       screen, and the screen is the only place a size can be judged. */
    data[i * 5 + 3] = bubble ? 7.5 + rnd() * 1.6 : 1.9 + rnd() * 0.8;
    data[i * 5 + 4] = bubble ? 1 : 0;
  }
  return data;
}
