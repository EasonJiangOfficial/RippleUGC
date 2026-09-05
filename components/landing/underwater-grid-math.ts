/**
 * THE WIGGLY GUIDELINE GRID — pure math, shared by the shader and its test.
 *
 * Owner, 2026-09-04: *"on the white sections, I feel like it's like too boring
 * right now. You know how on some websites, for example, Firecrawl ... there
 * are lines intersecting each other in the background. I want that but I want
 * the lines to be wiggly."*
 *
 * Firecrawl's grid is dead straight. Ours cannot be: the white sections are
 * the STILL DEEP (DESIGN.md, "The water story" step 6), so the guidelines are
 * seen THROUGH water and must never be ruler-straight. Two things bend them:
 *
 *   1. a STATIC wobble — this file — a two-octave sine of the perpendicular
 *      coordinate, a few px deep, that drifts very slowly. It is there before
 *      anyone touches the page and it is what stops the grid reading as CSS.
 *   2. the POINTER's height field — `UnderwaterGrid.tsx` — which displaces the
 *      whole grid by its gradient, so a drag bends the lines outward in rings.
 *
 * Everything numeric lives here, and `buildGridFrag()` builds the fragment
 * shader FROM these numbers, so the GLSL and the unit test can never drift
 * apart: there is one copy of each constant.
 */

import { STILL_AT, stillWater } from "./checker-flip-grid";

/* ── the grid ───────────────────────────────────────────────────────────── */

/** Cell size, css px. Firecrawl's is ~90; ours is a touch wider so the six
 *  feature cards never sit inside a single cell's worth of ruling. */
export const GRID_CELL_PX = 108;
/** Half the stroke, css px — a ~1px hairline. */
export const LINE_HALF_W_PX = 0.5;
/** Ink coverage of a line. 0.13 of Klein blue on white measures ~#dfe4f2:
 *  present at rest, gone the moment a card sits on it. */
export const LINE_ALPHA = 0.13;
/** The dot at every crossing — Firecrawl's one ornament. */
export const DOT_R_PX = 1.8;
export const DOT_ALPHA = 0.3;

/**
 * The wobble, as a sum of sines of the PERPENDICULAR coordinate: a vertical
 * line at x = n·cell is drawn at x + wobbleAt(y, t), so it snakes down the
 * page. Two octaves only — one reads as a sine wave, three reads as noise,
 * and neither reads as water seen from above.
 *
 * ⚠️ `speed` WAS 0.1 / -0.07 AND THAT WAS A BUG THE OWNER CAUGHT BY EYE.
 * Owner, 2026-09-04, on the landed first pass: *"also those wiggly lines
 * should move"*. They already did — at `amp * speed` = 5.5·0.1 + 2.4·0.07 =
 * 0.72 px/SECOND, i.e. 0.012 px per frame at 60fps, which is below the
 * threshold at which a 1px hairline on white can be seen to have moved at
 * all. "Slow ambient drift" was written as a period (a ~60s cycle) when the
 * thing a viewer actually perceives is a VELOCITY.
 *
 * So the numbers are now chosen from the velocity end. The lateral speed of
 * a point on a line is `Σ amp · speed`; at 3.0 and -2.2 rad/s that is
 * {@link WOBBLE_PEAK_PX_PER_FRAME} = 0.363 px/frame peak and ~0.20 px/frame
 * typical — a current you can see flowing without ever catching it moving.
 * The crest itself travels along the line at speed/freq: 222 px/s on the
 * long octave, 65 px/s on the short one, so what reads is water passing
 * through the ruling rather than the ruling wagging in place.
 *
 * Amplitudes are UNCHANGED, so {@link WOBBLE_MAX_PX} and everything that
 * depends on it (no two neighbouring lines may cross) is untouched.
 */
export const WOBBLE = [
  { amp: 5.5, freq: 0.0135, speed: 3.0, phase: 0 },
  { amp: 2.4, freq: 0.0338, speed: -2.2, phase: 1.7 },
] as const;

/** Worst-case excursion of the wobble, css px. Must stay well under half a
 *  cell or neighbouring lines cross and the grid stops reading as a grid. */
export const WOBBLE_MAX_PX = WOBBLE.reduce((sum, w) => sum + w.amp, 0);

/** The wobble a line at perpendicular coordinate `v` carries at time `t`. */
export function wobbleAt(v: number, t: number): number {
  let s = 0;
  for (const w of WOBBLE) s += w.amp * Math.sin(v * w.freq + t * w.speed + w.phase);
  return s;
}

/** d/dt of {@link wobbleAt} — how fast, in css px per second, the line at
 *  perpendicular coordinate `v` is sliding sideways right now. This is the
 *  quantity the owner was judging when he said the lines did not move. */
export function wobbleVelocityAt(v: number, t: number): number {
  let s = 0;
  for (const w of WOBBLE) {
    s += w.amp * w.speed * Math.cos(v * w.freq + t * w.speed + w.phase);
  }
  return s;
}

/** The fastest a line can ever slide, css px per second. */
export const WOBBLE_PEAK_PX_PER_S = WOBBLE.reduce(
  (sum, w) => sum + Math.abs(w.amp * w.speed),
  0,
);

/** The same number in the unit the eye actually judges: px per 60fps frame.
 *  Below ~0.1 a hairline reads as static; above ~0.5 the grid reads as
 *  nervous rather than as water. */
export const WOBBLE_PEAK_PX_PER_FRAME = WOBBLE_PEAK_PX_PER_S / 60;

/* ── the hand-off: the grid appears ON the checker's frozen frame ───────── */

/**
 * ⛔ THE FIRST PASS SCROLLED THE GRID INTO VIEW AND THE OWNER REJECTED IT
 * TWICE. *"after the transition to the features section clears that's when
 * the wiggly lines should show, right now there's a huge white gap"* and,
 * on a capture of the canvas's top edge riding up through an otherwise blank
 * white viewport, *"there's still this transition problem, freeze the frame
 * or something"*.
 *
 * Both reports are ONE defect: the canvas was `position: absolute` inside the
 * wrapper, so it started exactly where the wrapper started, and the wrapper
 * starts below the fold. Whatever opacity it was given, its TOP EDGE had to
 * cross the viewport — an edge is a seam, and a seam on a frozen white frame
 * is the only thing moving on screen.
 *
 * The fix is not a longer fade. The canvas is `position: fixed`, so it covers
 * the whole viewport and HAS no top edge, and its opacity is a pure map of
 * scroll that reaches 1 while the checkerboard's own frozen white is still
 * the only thing under it. The calm settles INTO the grid on the spot,
 * instead of the grid arriving from below.
 *
 * ⛔ AND THE SECOND PASS STILL LEFT A 160px BLANK WINDOW, BECAUSE IT ANCHORED
 * THE FADE TO THE WRONG EVENT. It started the rise at the moment the checker's
 * track reaches `FLIP_SHARE` — "the flip is over". But the checker's ink
 * is gone BEFORE that: {@link stillWater} thins the settled water to zero
 * width at choreography progress {@link CHECKER_INK_GONE} ≈ 0.97, which at
 * 1440×900 is ~112px of wheel EARLIER. Measured over nine horizontal bands at
 * that width, the middle seven read 0% ink from flip-end −120 all the way to
 * flip-end +20: a fully blank white viewport, nav and nothing else, for about
 * 160px. Anchoring "the transition has cleared" to a constant that describes
 * the TRACK rather than the PICTURE is the whole of that bug.
 *
 * So the fade is now anchored to the checker's own two picture events, both
 * read out of `checker-flip-grid.ts` rather than retyped:
 *
 *   · it STARTS at {@link STILL_AT} — the instant the last point of the field
 *     has gone flat and the still water begins to thin. Full-strength straight
 *     blue lines are still on screen, so opacity 0 there is invisible.
 *   · it REACHES 1 at {@link CHECKER_INK_GONE} — the instant that water has
 *     thinned to nothing.
 *
 * The grid is therefore at ~95% while the checker still has its last visible
 * ink, and there is no scroll position at which the viewport carries neither.
 * The calm does not hand over to the grid; it dissolves into it.
 */

/**
 * Choreography progress at which the checkerboard's last ink leaves the frame.
 *
 * ⚠️ FOUND BY ASKING {@link stillWater}, NEVER BY RETYPING ITS SHAPE. That
 * function's `1 - smooth(u / 0.7)` is the checkerboard's business and has been
 * retuned twice; a 0.97 written here would be a copy that goes quietly stale
 * and puts the white gap back. Bisection is exact to 1e-12 and costs 40
 * multiplications once at module load.
 */
export const CHECKER_INK_GONE = (() => {
  const ink = (p: number) => {
    const { width, alpha } = stillWater(p);
    return Math.max(0, width) * Math.max(0, alpha);
  };
  let lo = STILL_AT;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (ink(mid) > 0) lo = mid;
    else hi = mid;
  }
  return hi;
})();

/**
 * The scroll, in svh, that the wrapper's top edge still has to travel to reach
 * the bottom of the viewport AT THE MOMENT the checkerboard's flip track ends.
 *
 * The checker's flip ends `checkerTailSvh` before the end of its own track;
 * the cards' section is pulled up onto that tail by `sectionOverlapSvh`. The
 * difference is the dead white travel FeatureCards' own note measures at 17svh.
 */
export function deadTravelSvh(
  checkerTailSvh: number,
  sectionOverlapSvh: number,
): number {
  return checkerTailSvh - sectionOverlapSvh;
}

/**
 * How much EARLIER than the end of the flip track a given choreography
 * progress happens, in svh of wheel.
 *
 * The checker's scrollable track is `TRACK_HEIGHT - 100svh`, of which
 * `flipShare` is choreography; the tail is the rest, so the track length is
 * recovered as `checkerTailSvh / (1 - flipShare)` and nothing new has to be
 * exported from `CheckerFlip.tsx` for this to be exact.
 */
export function checkerLeadSvh(
  choreoProgress: number,
  flipShare: number,
  checkerTailSvh: number,
): number {
  if (!(flipShare > 0) || flipShare >= 1) return 0;
  const trackSvh = checkerTailSvh / (1 - flipShare);
  return flipShare * (1 - choreoProgress) * trackSvh;
}

/**
 * The canvas's opacity — a pure, reversible map of scroll and nothing else.
 *
 * Both bounds are given as a LEAD: how many svh the wrapper's top edge still
 * has to fall before it reaches the fold. Bigger lead = earlier in the scroll.
 *
 *  · IN: 0 at `fadeStartLeadSvh`, 1 at `fadeEndLeadSvh`. Both are still below
 *    the fold, so every pixel on screen through the whole rise is the
 *    checkerboard's own frame with the grid drawn onto it.
 *  · OUT: back to 0 over the same span before the wrapper's BOTTOM reaches the
 *    fold. A fixed canvas is not clipped by its wrapper, and the section after
 *    this one (pricing) paints its background in the block-background layer,
 *    i.e. UNDER every positioned element — so without this the grid would be
 *    drawn over the pricing section.
 *
 * `top`/`bottom` are the wrapper's viewport-space rect, px; `vh` the viewport
 * height, px.
 */
export function gridOpacity(
  top: number,
  bottom: number,
  vh: number,
  fadeStartLeadSvh: number,
  fadeEndLeadSvh: number,
): number {
  if (vh <= 0) return 0;
  const span = fadeStartLeadSvh - fadeEndLeadSvh;
  if (!(span > 0)) return 0;
  // svh the wrapper's top still has to travel to reach the fold.
  const lead = ((top - vh) / vh) * 100;
  const rising = (fadeStartLeadSvh - lead) / span;
  const falling = (bottom - vh) / ((span / 100) * vh);
  return Math.max(0, Math.min(1, Math.min(rising, falling)));
}

/** Distance from `coord` to the nearest gridline, css px — always in
 *  [0, cell/2]. This is the whole reason no line geometry exists: every
 *  fragment asks how far it is from a line instead. */
export function gridLineDistance(coord: number, cell: number = GRID_CELL_PX): number {
  const f = coord / cell;
  return Math.abs(f - Math.round(f)) * cell;
}

/* ── the hero's water, mirrored ─────────────────────────────────────────── */

/**
 * ⚠️ THESE ARE COPIES, AND THE TEST IS WHAT KEEPS THEM HONEST.
 *
 * Owner: *"make sure that for this white section I can just drag my cursor
 * around and it looks like I'm making a ripple through water, exactly like the
 * hero section."* "Exactly like" is a numeric claim, so the sim here runs the
 * same core (`stepWaveField`) on the same constants as
 * `components/landing/WaterRiverCanvas.tsx` — which declares them `const` at
 * module scope and exports none of them. That file belongs to the hero and is
 * not edited from here, so the numbers are re-declared and
 * `underwater-grid.test.ts` reads the hero's source and asserts every one of
 * them still matches. Change the hero and this goes red rather than silently
 * feeling different.
 */
export const HERO_CELL_PX = 6;
export const HERO_SUBSTEPS = 2;
export const HERO_INTERIOR_DAMP = 0.9935;
export const HERO_SPONGE_CELLS = 12;
export const HERO_WAVE_PUSH = 62;
export const HERO_FINGER_GAIN = 1.1;
export const HERO_FINGER_CAP = 0.9;
export const HERO_FINGER_RADIUS = 3.2;
export const HERO_TAP_MIN = 0.5;
export const HERO_TAP_MAX = 1.6;

/** The hero's sponge mask, verbatim: interior damping everywhere, ramping to
 *  heavy damping over `HERO_SPONGE_CELLS` at the border so a wake dies at the
 *  section edge instead of bouncing back off it. */
export function buildSponge(cols: number, rows: number): Float32Array {
  const sponge = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const edge = Math.min(x, y, cols - 1 - x, rows - 1 - y);
      const t = Math.min(1, edge / HERO_SPONGE_CELLS);
      sponge[y * cols + x] = HERO_INTERIOR_DAMP * (0.86 + 0.14 * t);
    }
  }
  return sponge;
}

/* ── the cards, seen through the water ─────────────────────────────────── */

/**
 * Owner, 2026-09-04: *"the cards look like they're above the water when they
 * should be below the water, me moving the cursor over them should distort
 * how they look"*. That ruling stands. What changed is the COST.
 *
 * ⛔ THE FIRST BUILD WARPED THE CARDS WITH AN SVG `feDisplacementMap`, AND
 * THAT IS THE LAG THE OWNER THEN REPORTED: *"why is the water drag effect on
 * this section so laggy"*. A filtered subtree cannot stay a cheap composited
 * layer, so Chrome re-produced the filter over the WHOLE card grid
 * (1240x1614 css px = 8M device px at dpr 2) on essentially every frame,
 * while two fixed full-viewport canvases repainted underneath it. Measured
 * p50 frame interval in one harness at 1440x900, dpr 2, on a 3s drag across
 * the cards: hero water 125ms, this section 267ms, and the SAME section with
 * nothing changed but `filter: none` on the grid, 150ms. Tuning the filter
 * instead, clipping its region, halving the feImage writes, halving the
 * refresh rate, all three together, recovered at most 14.6%. Only removal
 * moved the number, and the 15fps gate on the tile was inert anyway because
 * the section's own frame interval was longer than the 66.7ms it gated.
 *
 * So the distortion is now a per-card TRANSFORM, written every frame from the
 * same height field the grid already simulates: translate for the shove,
 * a degree or two of rotate for the tilt across the card, and a percent or
 * two of scale for the lens. A transform is compositor work, measured at
 * 133.4ms p50 against 133.3ms for deleting the effect outright, i.e. free.
 */

/** How far a card is shoved per unit of field gradient, css px. Deliberately
 *  {@link HERO_WAVE_PUSH}: the ruling under the card is displaced by exactly
 *  this, so the card swims WITH the grid it is lying on rather than against
 *  it. */
export const CARD_PUSH_PX = HERO_WAVE_PUSH;
/** Ceiling on that shove, css px. The old filter's ceiling was a +/-7px
 *  displacement; a whole card may move a little further because it moves as
 *  one piece and nothing inside it shears. */
export const CARD_MAX_PX = 12;
/**
 * Degrees of tilt per unit of the surface's own slope under the card. The
 * tilt is what makes the card read as FLOATING on the water rather than
 * sliding on glass.
 *
 * ⛔ IT WAS DRIVEN BY THE GRADIENT DIFFERENCE BETWEEN THE CARD'S TWO QUARTER
 * POINTS AND THAT TERM WAS DEAD. A wake is local: the finger's impulse
 * radius is about 19px, so a quarter of a 400px card away the field is
 * already zero and the difference is the difference of two zeros. Captured:
 * `matrix(…, 5.34e-05, -5.34e-05, …)`, three thousandths of a degree. A card
 * lying on water tilts with the SLOPE under it, which is `gx`, and that is
 * never zero while the water is moving.
 */
export const CARD_TILT_DEG_PER_UNIT = 9;
/** Owner's ceiling: *"a small rotate (a degree or two max)"*. */
export const CARD_MAX_TILT_DEG = 1.6;
/** Lens gain: a crest under the card magnifies it, a trough shrinks it. */
export const CARD_SCALE_PER_UNIT = 0.022;
/** 2%, and no more: past that the card's text resamples visibly. */
export const CARD_MAX_SCALE = 0.02;
/** Per-frame approach to the target. Low enough that a 240Hz mouse cannot
 *  make the cards buzz, high enough that the card is under the wake and not
 *  behind it. */
export const CARD_EASE = 0.18;
/** Below this the card is called settled, snapped to exactly identity, and
 *  its `transform` is REMOVED, so a page nobody has touched carries no
 *  transform, no promoted layer and no cost at all. */
export const CARD_SETTLE_PX = 0.04;

/** What one card does, given the field sampled at and around its centre.
 *
 *  `gx`/`gy` are the field's gradient where the pointer meets the card (the
 *  same central difference the shader takes) and `h` the height there. The
 *  shove is the gradient, the tilt is the slope across it, the lens is the
 *  height. */
export function cardWaterTransform(
  gx: number,
  gy: number,
  h: number,
): { x: number; y: number; rot: number; scale: number } {
  const clamp = (v: number, m: number) => (v > m ? m : v < -m ? -m : v);
  return {
    x: clamp(gx * CARD_PUSH_PX, CARD_MAX_PX),
    y: clamp(gy * CARD_PUSH_PX, CARD_MAX_PX),
    rot: clamp(gx * CARD_TILT_DEG_PER_UNIT, CARD_MAX_TILT_DEG),
    scale: 1 + clamp(h * CARD_SCALE_PER_UNIT, CARD_MAX_SCALE),
  };
}

/** Below this peak |height| the water is still: the cards ease back to
 *  identity and drop their transforms, and a static page pays nothing. */
export const WATER_ENERGY_MIN = 0.02;

/** The ripple shadow, now drawn BY THE GRID PASS rather than by a second
 *  full-viewport canvas. On a white ground light cannot be added (DESIGN.md,
 *  "the still deep"), so what moves over the paper is ink gained in the
 *  troughs and along the steep flanks.
 *
 *  ⛔ IT USED TO BE ITS OWN `position: fixed` CANVAS, painted with
 *  `putImageData` at the sim's lattice size and CSS-stretched to the whole
 *  viewport. Measured at 1440x900 dpr 2, with the card filter already gone,
 *  hiding that one element took the drag from 166.6ms to 92.5ms per frame:
 *  a second full-viewport composited layer costs more than the pixels it
 *  carries. The same numbers now come out of the fragment shader that is
 *  already sampling this exact field, for no extra pass and no extra layer.
 *  The one visible consequence: the wash is under the cards' glass instead
 *  of over it, and the cards' own distortion carries the water across them. */
export const CAUSTIC_TROUGH_ALPHA = 0.06;
export const CAUSTIC_SLOPE_ALPHA = 0.05;
export const CAUSTIC_MAX_ALPHA = 0.1;

/* ── the shader ─────────────────────────────────────────────────────────── */

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** GLSL for `wobbleAt`, generated from the same table. */
export function wobbleGlsl(): string {
  const terms = WOBBLE.map(
    (w) => `${f(w.amp)} * sin(v * ${f(w.freq)} + t * ${f(w.speed)} + ${f(w.phase)})`,
  );
  return `float wob(float v, float t) {\n  return ${terms.join("\n       + ")};\n}`;
}

/**
 * The fragment pass. One fullscreen triangle, no blending (a single opaque
 * write of an unpremultiplied RGBA, so the canvas composites over the white
 * ground exactly once), and no per-line geometry: the grid is a distance
 * field evaluated in the DISPLACED coordinate space.
 *
 * Order matters and is the whole effect:
 *   p  — fragment position in css px, y down, so pointer coords need no flip
 *   q  — p pushed by the height field's gradient: REFRACTION. This is why a
 *        drag bends the grid outward in rings instead of drawing rings on it.
 *   qx — q plus the static wobble of the perpendicular axis.
 * The distance to a gridline is then measured in q, and the lines inherit
 * every bend for free.
 */
export function buildGridFrag(): string {
  return `#version 300 es
precision highp float;
out vec4 fragColor;

// ⚠️ EVERY COORDINATE IN THIS SHADER IS VIEWPORT SPACE, AND THE GRID IS
// ANCHORED TO THE VIEWPORT RATHER THAN TO THE PAGE. That is a ruling, not an
// omission. The checkerboard hands over a FROZEN frame and the cards PIN on
// it — owner, on the first pass: *"freeze the frame or something"* — so a
// ruling that slid upward through the hand-off would be the only thing moving
// on a frame whose whole job is to be still, and would then slide underneath
// cards that are themselves pinned. The reader is IN this water, not looking
// at a backdrop behind it; what makes it alive is the wobble's own drift and
// the pointer, both of which are here.
uniform vec2  uRes;      // VIEWPORT size, css px (the canvas is fixed)
uniform float uScale;    // drawing-buffer px per css px
uniform float uTime;     // seconds
uniform sampler2D uHeight;
uniform vec3  uSim;      // x = sim cell px, y = cols, z = rows
uniform float uMotion;   // 0 = reduced motion: static grid, no water
uniform vec3  uInk;      // --landing-blue, 0..1

${wobbleGlsl()}

void main() {
  // Viewport css px, y down, so pointer coords need no flip.
  vec2 p = vec2(gl_FragCoord.x / uScale, uRes.y - gl_FragCoord.y / uScale);

  // ── the water ────────────────────────────────────────────────
  // Cell index 1 is css px 0 (the sim keeps a one-cell margin), and a cell's
  // texel centre is (i + 0.5) / n.
  vec2 n = uSim.yz;
  vec2 huv = (p / uSim.x + 1.5) / n;
  vec2 texel = 1.0 / n;
  float hl = texture(uHeight, huv - vec2(texel.x, 0.0)).r;
  float hr = texture(uHeight, huv + vec2(texel.x, 0.0)).r;
  float hu = texture(uHeight, huv - vec2(0.0, texel.y)).r;
  float hd = texture(uHeight, huv + vec2(0.0, texel.y)).r;
  float h  = texture(uHeight, huv).r * uMotion;
  vec2 grad = vec2(hr - hl, hd - hu) * 0.5 * uMotion;

  // ── the displaced coordinate space ───────────────────────────
  vec2 q = p + grad * ${f(HERO_WAVE_PUSH)};
  float t = uTime * uMotion;
  float qx = q.x + wob(q.y, t);
  float qy = q.y + wob(q.x + 137.0, t + 4.0);

  // ── the grid, as a distance field ────────────────────────────
  float cell = ${f(GRID_CELL_PX)};
  float dx = abs(fract(qx / cell + 0.5) - 0.5) * cell;
  float dy = abs(fract(qy / cell + 0.5) - 0.5) * cell;
  // Antialias over one buffer pixel, never less than 0.7 css px, so a grid on
  // a downscaled buffer softens instead of shimmering.
  float aa = max(1.0 / uScale, 0.7);
  float hw = ${f(LINE_HALF_W_PX)};
  // max(), not a sum: summing doubles the ink at every crossing and prints a
  // dark plus sign under the dot that is supposed to be the crossing's mark.
  float lines = max(smoothstep(hw + aa, hw - aa, dx), smoothstep(hw + aa, hw - aa, dy));
  // dot() is a GLSL builtin; shadowing it compiles on some drivers and not
  // on others, so the crossing mark is named pip.
  float pip = smoothstep(${f(DOT_R_PX)} + aa, ${f(DOT_R_PX)} - aa, length(vec2(dx, dy)));

  float a = max(lines * ${f(LINE_ALPHA)}, pip * ${f(DOT_ALPHA)});

  // ── caustics ─────────────────────────────────────────────────
  // On a WHITE ground a crest cannot be drawn brighter than the paper, so the
  // "brightening along crests" is carried the only way white allows: the ink
  // gains where the surface rises, and a whisper of blue wash follows the
  // steep flanks, which is what makes the bent grid read as seen THROUGH
  // moving water rather than as a warped picture of a grid.
  float crest = clamp(h * 2.4, 0.0, 1.0);
  float slope = clamp(length(grad) * 5.0, 0.0, 1.0);
  a *= 1.0 + crest * 0.85;
  a += slope * 0.035;

  // ── the ripple shadow, FOLDED IN FROM ITS OWN CANVAS ─────────
  // This was a second position:fixed full-viewport canvas, painted with
  // putImageData at the sim's lattice size and stretched by CSS. Hiding that
  // one element took a drag from 166.6ms to 92.5ms per frame at 1440x900,
  // dpr 2: a second full-viewport composited layer costs far more than the
  // pixels it carries. Same field, same three constants, same arithmetic,
  // one pass. grad already carries uMotion, so reduced motion is still a
  // flat ground. Composited OVER the ruling, so a line inside a trough is
  // the sum of both and never the darker of the two.
  float trough = max(0.0, -h) * 2.0;
  float flank = (abs(grad.x) + abs(grad.y)) * 5.0;
  float wash = min(
    ${f(CAUSTIC_MAX_ALPHA)},
    trough * ${f(CAUSTIC_TROUGH_ALPHA)} + flank * ${f(CAUSTIC_SLOPE_ALPHA)}
  );
  a = a + wash * (1.0 - a);

  fragColor = vec4(uInk, clamp(a, 0.0, 1.0));
}
`;
}

/** One vertex, one triangle, no attributes worth naming. */
export const GRID_VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;
