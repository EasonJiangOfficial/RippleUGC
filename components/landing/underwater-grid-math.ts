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
 * The static wobble, as a sum of sines of the PERPENDICULAR coordinate: a
 * vertical line at x = n·cell is drawn at x + wobbleAt(y, t), so it snakes
 * down the page. Two octaves only — one reads as a sine wave, three reads as
 * noise, and neither reads as water seen from above.
 *
 * `speed` is radians per second: 0.1 rad/s is a full cycle every ~60s, which
 * is the "slow ambient drift". Fast enough to notice on a second look, slow
 * enough that nobody watches it.
 */
export const WOBBLE = [
  { amp: 5.5, freq: 0.0135, speed: 0.1, phase: 0 },
  { amp: 2.4, freq: 0.0338, speed: -0.07, phase: 1.7 },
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

uniform vec2  uRes;      // wrapper size, css px
uniform float uScale;    // drawing-buffer px per css px
uniform float uTime;     // seconds
uniform sampler2D uHeight;
uniform vec3  uSim;      // x = sim cell px, y = cols, z = rows
uniform float uMotion;   // 0 = reduced motion: static grid, no water
uniform vec3  uInk;      // --landing-blue, 0..1

${wobbleGlsl()}

void main() {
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

  fragColor = vec4(uInk, clamp(a, 0.0, 1.0));
}
`;
}

/** One vertex, one triangle, no attributes worth naming. */
export const GRID_VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;
