/**
 * THE HELIX — a white ribbon wrapped on an invisible vertical cylinder,
 * descending through the viewport as the visitor scrolls. WebGL2, no
 * dependency, one draw call.
 *
 * ═══ WHAT PERPLEXITY ACTUALLY DRAWS, MEASURED ══════════════════════════════
 * Captured from perplexity.ai/products/computer at four scroll positions in a
 * real browser. Their section (`.computer-unifies`) is 2160px over a 900px
 * viewport — a 240vh track — and carries THREE canvases: `unifies-dreamcloud`
 * (the ground) plus `unifies-helix-back` and `unifies-helix-front`. At scroll 0
 * the frame is empty; the band enters from the TOP, corkscrews down through
 * ~2.5 visible turns, and at scroll 1 it has gone and the next section is
 * arriving. The loop spans the full 1440 width, one turn per ~900px of descent,
 * band ~130px on screen, and the copy on it FORESHORTENS — huge on the near
 * pass, small and dim on the far one. That is a perspective camera on a real
 * 3D strip, not a 2D path.
 *
 * ═══ THE MODEL ═════════════════════════════════════════════════════════════
 * A helix about a vertical axis:
 *
 *     P(t) = ( R·sin t ,  y₀ − k·t ,  R·cos t )        k = pitch / 2π
 *
 * The strip's width runs along `normalize(cross(T, radial))`, which is the
 * cylinder's surface tangent perpendicular to the path — so the band lies ON
 * the tube like a wrapped label, standing nearly vertical on screen and
 * collapsing to a narrow sliver at the silhouette. That collapse is the "fold"
 * the reference shows at each side, and it comes out of the geometry for free.
 *
 * Scroll moves `y₀` and the strip's ROLL. Neither touches the CENTRELINE's
 * depth: `z = R·cos t` is fixed for every segment for the life of the section,
 * so the back-to-front draw order is computed once on the CPU and baked into an
 * index buffer. No depth buffer, no per-frame sort, and alpha blending is
 * correct because the far half is always drawn first.
 *
 * ⚠️ The roll DOES move each edge off that centreline, by at most `halfWidth`
 * — 46 units against a radius of 820, under six per cent. That is well inside
 * one segment's depth step, so the order stays right. Anything that moves a
 * vertex further than that (a bigger band, a smaller radius, a wobble on the
 * axis) invalidates this and needs a real per-frame sort or a depth buffer.
 *
 * ═══ WHY NOTHING IS VISIBLE AT PROGRESS 0 ══════════════════════════════════
 * ⛔ AT PROGRESS 0 THE BAND SITS EXACTLY ON THE TOP EDGE, NOT PEEKING IN, AND
 * THAT IS A BUG FIX AND NOT A TASTE CALL.
 *
 * The section is a 2700px track whose child is `position: sticky`. It PINS at
 * `scrollY = sectionTop - navHeight`, but `scrollYProgress` for
 * `offset: ["start start", "end end"]` does not leave 0 until `scrollY =
 * sectionTop` — and for the ~840px BEFORE the pin, the section is on screen and
 * still rising, carrying its sticky child with it. Anything drawn near the top
 * of that child therefore enters at the BOTTOM of the viewport and travels
 * UPWARD, at exactly page speed, while `progress` is pinned at 0 and the helix
 * is not animating at all. That is precisely what the owner reported twice:
 * *"section 3 ribbon still doesnt start at the top"*, then *"it looks like the
 * banner starts from the bottom but is going up while it's supposed to look
 * like it's going in the opposite direction up to down"*.
 *
 * It was never a sign error in the shader or in the scroll mapping; the helix
 * was already descending correctly once the section pinned. The fix is to put
 * the band OFF the top edge at progress 0, so the whole pre-pin window renders
 * plain Klein blue — continuous with the flood that hands off into it — and the
 * band's first appearance is it coming down from the top of a frame that has
 * already stopped moving.
 *
 * ⛔ NO GAUSSIAN BLUR ANYWHERE. The owner's word on the first attempt was "the
 * band is low res and cut off". Edges are a `smoothstep` on the across-band
 * coordinate — about eight device pixels of falloff — and everything else is
 * geometry at `devicePixelRatio`. The logos live in a mipmapped texture and are
 * sampled with the band's own perspective, so they sit on the surface and
 * foreshorten with it instead of floating flat over it.
 */

import type { Brand } from "./brand-ribbon-path";
import {
  CAUSTIC_PEAK,
  PARTICLE_SCROLL_SPAN,
  SHAFTS,
  SHAFT_PEAK,
  TINT_TOWARD_WATER,
  VIGNETTE_PEAK,
  buildParticles,
  causticIntensity,
  layerScale,
  lightDepth,
  lightEnvelope,
  moteBrightness,
  particleParallax,
  shaftIntensity,
  shaftReach,
} from "./brand-ribbon-light";
import { ribbonPassOrder } from "./brand-ribbon-sequence";

export type HelixConfig = {
  /** Cylinder radius, world units. Sets how wide the loop swings. */
  readonly radius: number;
  /** Vertical drop per full turn, world units. */
  readonly pitch: number;
  /** Half the band's width, world units. */
  readonly halfWidth: number;
  /** Turns of band that exist. Must outrun the viewport at both ends. */
  readonly turns: number;
  /** Runs of [label, ...logos] per turn. Sets content density. */
  readonly runsPerTurn: number;
  /** Camera distance. Larger = flatter; must exceed `radius`. */
  readonly cameraDistance: number;
  /** Label size as a fraction of the band's width. */
  readonly labelScale: number;
  /**
   * Radians the strip ROLLS about its own centreline per turn of the helix.
   *
   * ⚠️ THIS IS THE ONLY THING THAT MAKES THE BAND LOOK ALIVE, and the reason is
   * a geometric fact that cost a round: rotating a helix about its own axis is
   * EXACTLY equal to sliding it along that axis. So a helix that only descends
   * — however fast — is a rigid translation, and the eye reads a rigid
   * translation of a full-bleed object as the PAGE moving, which is what the
   * owner said: *"it doesnt look like the ribbon is the thing moving it looks
   * like the page is the thing moving"*. Rolling the strip is not a rigid
   * motion: the band turns its face to the camera, narrows to an edge, and
   * opens again, so the silhouette changes shape from frame to frame and the
   * logos wrap around the edge.
   *
   * ⚠️ IT OSCILLATES, IT DOES NOT ACCUMULATE. The first version added a fixed
   * roll per turn, which walks past π on the second turn — and a strip rolled
   * past π is showing its back, so every logo below the first turn rendered
   * UPSIDE DOWN. A sine keeps the face toward the camera at all times: the band
   * leans one way, flattens, leans the other, and the copy never inverts.
   */
  readonly rollAmplitude: number;
  /** Twist waves along the band per turn of the helix. */
  readonly rollWaves: number;
  /** Radians the twist WAVE travels along the band across the whole track. */
  readonly rollDrift: number;
  /** Runs of content the band slides along itself across the track. */
  readonly contentDrift: number;
  /**
   * Atlas width for one run, in texels.
   *
   * ⚠️ IT TRACKS THE RUN'S LENGTH, NOT THE SCREEN. One run has to hold the
   * label plus every brand, so lengthening the run to fit more marks without
   * widening the atlas is exactly how the band goes soft again.
   */
  readonly atlasWidth: number;
  /**
   * How many DIFFERENT runs the strip carries before it repeats itself.
   *
   * ⚠️ THIS IS THE FIX FOR *"I'm seeing the same logos on each line"*. The
   * strip's `u` advances by `runsPerTurn` per turn, so a single tiled run puts
   * the identical picture on every turn — see `brand-ribbon-sequence.ts` for
   * the arithmetic. Baking `passes` differently-ordered runs and picking the
   * layer from `floor(u)` moves the repeat from once per turn to once per
   * `passes` turns.
   *
   * ⚠️ IT COSTS TEXTURE MEMORY LINEARLY AND NOTHING ELSE. Same draw call, same
   * geometry, same sampler; a 2D ARRAY texture rather than a 2D one. Four is
   * chosen because ~2.5 turns are in frame at once, so no repeat can ever be
   * on screen twice, and because the near/far coverage the sequence module
   * guarantees needs four passes to be satisfiable at all (three leaves a
   * brand that never reaches the inner band).
   */
  readonly passes: number;
};

/**
 * Tuned against the reference frame by frame, not by eye:
 *
 *   • `scale = vw / 2R` = 0.878 at 1440, and the near pass is magnified
 *     `D / (D − R)` = 1.59× — so a 46-unit half-width lands at ~130 screen px,
 *     which is what Perplexity's band measures.
 *   • 410 of pitch is ~360 screen px per turn, so ~2.5 turns are in frame at
 *     once. The first pass at 900 gave ONE turn and a band 195px thick, which
 *     is why it read as a giant close-up rather than a helix.
 *   • 3 runs per turn puts a slot every ~267 screen px near — five or six items
 *     across the frame, the reference's density.
 */
export const DESKTOP_HELIX: HelixConfig = {
  radius: 820,
  pitch: 410,
  halfWidth: 46,
  turns: 7,
  /* ⬅️ 1.36 -> 1. The label rode the helix 1.36 times per revolution, which
     at 7 turns put "USED BY CREATORS AT:" on screen three or four times in a
     single viewport — a label repeated that often stops being a label and
     becomes a pattern. One run per turn is one label per revolution.
     Slot WIDTH is `arcPerTurn / runsPerTurn`, so the run is proportionally
     longer and the marks proportionally larger; the density that goes is the
     repetition, not the content. */
  runsPerTurn: 1,
  atlasWidth: 8192,
  passes: 4,
  cameraDistance: 2200,
  labelScale: 0.26,
  rollAmplitude: 0.95,
  rollWaves: 1.35,
  rollDrift: Math.PI * 2.4,
  contentDrift: 0.45,
};

/**
 * ⚠️ A PHONE IS NOT THE DESKTOP HELIX SCALED DOWN. The loop always spans the
 * viewport width, so `scale = vw / (2R)`. Keep R at 820 on a 375-wide screen
 * and the band lands at 34px — a thread. Shrinking the radius and thickening
 * the band in world units puts it back at ~96px, a quarter of the screen,
 * which is the "narrower band" a phone wants without it vanishing.
 */
export const COMPACT_HELIX: HelixConfig = {
  radius: 420,
  pitch: 700,
  halfWidth: 66,
  turns: 7,
  runsPerTurn: 0.9,
  atlasWidth: 6144,
  passes: 4,
  cameraDistance: 1200,
  labelScale: 0.3,
  rollAmplitude: 0.8,
  rollWaves: 1.1,
  rollDrift: Math.PI * 1.8,
  contentDrift: 0.35,
};

/** Segments per turn. 128 keeps the silhouette smooth at 1440 for ~40 KB. */
const SEGMENTS_PER_TURN = 128;

/** How much of the band's half-width fades out at each edge. */
const EDGE_FEATHER = 0.045;

/**
 * Atlas widths are per frame — see `HelixConfig.atlasWidth`. They are sized for
 * the NEAREST pass at DPR 2, not for the average: a run is magnified 1.59× and
 * scaled 0.878 at 1440, so the near band wants roughly two device pixels per
 * atlas texel. Anything less is undersampled exactly where the visitor looks,
 * which is what "low res" means here.
 */

/**
 * Slots the label occupies; every brand takes one.
 *
 * Three, not two: the run got much longer when the eleven open-deal logos were
 * added, so each slot got narrower — and the label, which auto-shrinks to fit
 * its slot, came out at 14% of the band's height on a phone. Widening its share
 * puts it back to something you can read at arm's length.
 */
export const LABEL_SLOTS = 3;

const VERT = `#version 300 es
precision highp float;
in float a_t;
in float a_side;
uniform float u_radius, u_k, u_yOffset, u_camera, u_scale, u_halfWidth, u_uPerT;
uniform float u_rollAmp, u_rollFreq, u_roll, u_uOffset, u_tMax;
uniform vec2 u_half;
out vec2 v_uv;
out float v_near;
out float v_end;
void main() {
  float c = cos(a_t), s = sin(a_t);
  vec3 p = vec3(u_radius * s, u_yOffset - u_k * a_t, u_radius * c);
  vec3 tangent = vec3(u_radius * c, -u_k, -u_radius * s);
  vec3 radial = vec3(s, 0.0, c);
  // The cylinder's surface tangent across the path: the band lies ON the tube.
  vec3 across = normalize(cross(tangent, radial));
  // Roll the strip about its own centreline: normal completes the frame, so
  // rolling swings the width vector from flat-on-the-tube to facing-the-camera
  // and back. That is the twist, and it is what a pure descent cannot fake.
  vec3 normal = normalize(cross(across, tangent));
  float roll = u_rollAmp * sin(u_rollFreq * a_t + u_roll);
  vec3 width = across * cos(roll) + normal * sin(roll);
  p += width * (a_side * u_halfWidth);
  float w = u_camera / (u_camera - p.z);
  gl_Position = vec4(p.xy * w * u_scale / u_half, 0.0, 1.0);
  v_uv = vec2(a_t * u_uPerT + u_uOffset, a_side * 0.5 + 0.5);
  v_near = p.z / u_radius;
  v_end = a_t / u_tMax;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_near;
in float v_end;
// ⚠️ AN ARRAY, AND THE PRECISION IS NOT OPTIONAL. GLSL ES 3.00 gives a default
// precision to sampler2D and to nothing else, so an undeclared
// sampler2DArray is a compile error and a band that never appears.
uniform highp sampler2DArray u_atlas;
uniform float u_feather;
uniform float u_sideSel;
uniform float u_passes;
uniform vec3 u_ground;
out vec4 outColor;
void main() {
  // ═══ THE FRONT/BACK SPLIT ═══════════════════════════════════════════════
  // v_near is the fragment's own view-space z over the radius, so its SIGN
  // is which half of the cylinder the fragment is on: positive is the near
  // pass (between the camera and the axis), negative is the far one. Keeping
  // only one sign lets the same geometry be drawn into two stacked canvases
  // with the DOM phone sandwiched between them, so the band swirls AROUND the
  // phone instead of always over it or always under it.
  //   u_sideSel = 0 draws the whole helix, which is what a single canvas wants.
  // The two halves OVERLAP by SIDE_OVERLAP rather than meeting on an exact
  // zero: the seam sits at the silhouette, where the strip has rolled edge-on
  // to a sliver, and a shared sliver of white over white is invisible while a
  // one-pixel gap between the canvases would not be.
  if (u_sideSel * v_near < -0.02) discard;
  float v = v_uv.y;
  // The ONLY softness on this band, and it is one pixel-space ramp across the
  // edge — not a blur over the whole shape, which is what made the first
  // attempt read as a smudge.
  float edge = smoothstep(0.0, u_feather, v) * smoothstep(0.0, u_feather, 1.0 - v);
  // ⚠️ AND THE TWO ENDS, WHICH ARE NOT THE SAME PROBLEM. The strip stops
  // somewhere, and a strip that stops is a hard rectangular cut across the
  // band — visible at scroll 0, where the leading end peeks into the frame.
  // Dissolving the last few per cent of the length turns that butt end into
  // the band simply running out.
  edge *= smoothstep(0.0, 0.03, v_end) * smoothstep(0.0, 0.03, 1.0 - v_end);
  // ⚠️ THE FAR PASS IS SEEN FROM BEHIND, SO ITS TEXTURE IS MIRRORED. On a
  // cylinder the back of the strip faces away from the camera, and reading the
  // same uv there renders every logo and the label backwards — the owner saw
  // exactly that. Flipping u on back-facing fragments makes the far side read
  // forwards. The flip is discontinuous, but only at the silhouette, where the
  // band has collapsed to a sliver and nothing is legible anyway.
  vec2 uv = gl_FrontFacing ? v_uv : vec2(-v_uv.x, v_uv.y);
  // ═══ WHICH PASS THIS PART OF THE STRIP IS SHOWING ═══════════════════════
  // uv.x counts RUNS along the band, so its integer part is which run and
  // its fraction is where inside that run — one pass per turn at
  // runsPerTurn = 1. Tiling one baked run (the old texture() call with
  // WRAP_S = REPEAT) is precisely why every turn carried the same marks at
  // the same place: fract was all the sampler ever saw. Reading the integer
  // part as an ARRAY LAYER instead puts a different order on each turn, at
  // the same one draw call and the same one sampler.
  //
  // ⚠️ textureGrad, NOT texture. fract is discontinuous once per run and
  // the layer steps there too, so automatic LOD would read a huge derivative
  // on that one fragment quad and blur a column into the band at every join.
  // The derivatives are taken from the CONTINUOUS coordinate instead.
  vec2 dx = vec2(dFdx(uv.x), dFdx(uv.y));
  vec2 dy = vec2(dFdy(uv.x), dFdy(uv.y));
  float layer = mod(floor(uv.x), u_passes);
  vec4 ink = textureGrad(u_atlas, vec3(fract(uv.x), uv.y, layer), dx, dy);
  vec3 col = mix(vec3(1.0), ink.rgb, ink.a);
  // Depth: the far pass sinks toward the ground colour so the turns read as
  // turns rather than as two bands crossing.
  float near = v_near * 0.5 + 0.5;
  col = mix(mix(u_ground, col, 0.62), col, near);
  outColor = vec4(col, edge);
}`;

/* ═══════════════════════════════════════════════════════════════════════════
 * LIGHT FROM ABOVE — an extra pass in this same context, under the band.
 *
 * Owner, 2026-09-04: *"the phone in the ribbon looks 3D but the background is
 * a completely flat color"*, then, picking the option: *"Light from above.
 * Soft light shafts fall from the top and fade as you go deeper. Slow caustic
 * light patterns drift across the water. A few small motes and bubbles float,
 * moving a little with scroll. All of this lives in the ribbon's existing
 * WebGL layer, so it costs nothing new."*
 *
 * ⛔ NO NEW CANVAS AND NO NEW CONTEXT. The page already sits near Chrome's cap
 * on live WebGL contexts, and the thing evicted when it is crossed is the
 * hero's water (see `destroy()` below). So this paints into the FAR half's
 * context, first in the same frame, and the far band, the phone and the near
 * band all still land on top of it untouched.
 *
 * ═══ WHY THE LAYER IS ONE ALPHA BLEND AND NOT AN ADDITIVE ONE ══════════════
 * The canvas is transparent over the frame's CSS background, and that
 * background is the water's colour — `--landing-blue` mixing to
 * `--landing-deep` on `--ribbon-depth`. The browser composites this canvas as
 *
 *     out = C·A + bg·(1 − A)
 *
 * so there is no additive route to the page's own background, and no way to
 * DARKEN one (the vignette) by adding to it. Both fall out of one un-
 * premultiplied pixel if the layer is expressed as "blend the water toward the
 * light colour by `l`, then darken the result by `v`":
 *
 *     A = l·(1 − v) + v          C = tint · l·(1 − v) / A
 *     ⇒ out = (1 − v) · ( tint·l + bg·(1 − l) )
 *
 * which is exactly that, and needs no knowledge of `bg` at all — so the light
 * keeps working while the water darkens underneath it.
 *
 * ⛔ AND IT IS EXACTLY NOTHING AT BOTH SEAMS. `lightEnvelope` is zero at
 * progress 0 and 1, so `A` is zero, so the fragment is discarded and the frame
 * composites as flat Klein at the top and flat `--landing-deep` at the bottom.
 * The word stack hands over the first; `CheckerFlip` opens on the second. A
 * layer that only faded CLOSE to zero would be a full-width step at a hand-off.
 */

/** The phase reduced motion freezes at: shafts and caustics mid-sway. */
const FROZEN_PHASE = 12.5;

/** One run of the caustic net, CSS px at a 1440 frame. */
const CAUSTIC_CELL = 220 / 1440;
/** How far that net drifts per second, as a fraction of the frame's width. */
const CAUSTIC_DRIFT = 8 / 1440;

const LIGHT_VERT = `#version 300 es
void main() {
  // A fullscreen triangle from gl_VertexID: no attributes, no buffer, no VAO
  // state to get wrong between this pass and the band's.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function lightFragSource(): string {
  const beams = SHAFTS.map((s) => {
    const lean = Math.tan((s.leanDeg * Math.PI) / 180).toFixed(6);
    const halfW = (s.widthPx / 2 / 1440).toFixed(6);
    const rate = ((Math.PI * 2) / s.swayPeriod).toFixed(6);
    return `  beam(uv, yt, ar, ${s.cx.toFixed(4)}, ${lean}, ${halfW}, ${s.end.toFixed(4)}, ${rate}, ${s.swayAmp.toFixed(5)}, ${s.phase.toFixed(4)}, sum);`;
  }).join("\n");

  return `#version 300 es
precision highp float;
uniform vec2 u_res;      // the drawing buffer, device px
uniform float u_time;    // seconds; frozen for reduced motion
uniform float u_fade;    // lightEnvelope(progress): 0 at both seams
uniform float u_reach;   // shaftReach(depth)
uniform float u_shaft;   // shaftIntensity(depth)
uniform float u_caustic; // causticIntensity(depth)
uniform vec3 u_tint;     // white, pulled a little toward the water
out vec4 outColor;

const float SHAFT_PEAK = ${SHAFT_PEAK.toFixed(4)};
const float CAUSTIC_PEAK = ${CAUSTIC_PEAK.toFixed(4)};
const float VIGNETTE_PEAK = ${VIGNETTE_PEAK.toFixed(4)};
const float CELL = ${CAUSTIC_CELL.toFixed(6)};
const float DRIFT = ${CAUSTIC_DRIFT.toFixed(6)};

/**
 * One beam. Gaussian across its width — soft edge to edge, never a stripe —
 * brightest at the top edge and gone by \`end\`, which \`u_reach\` shortens as
 * the water gets deeper. \`lean\` is measured in the frame's own width so a
 * narrow viewport gets the same angle on screen, and every beam leans the same
 * way because there is one sun.
 */
void beam(vec2 uv, float yt, float ar, float cx, float lean, float halfW,
          float end, float rate, float swayAmp, float phase, inout float sum) {
  float along = smoothstep(end * u_reach, 0.0, yt);
  if (along <= 0.0) return;
  float bx = cx + lean * yt / ar + swayAmp * sin(u_time * rate + phase);
  /* A beam SPREADS as it goes down, the way a shaft from a point above does,
     and it spreads HARD: 1.9x over the descent left six beams overlapping from
     the top edge, which is how a set of shafts turns into one band of haze.
     2.8x, from a narrow top, is the cone. Constant-width beams are the other
     failure and are what make a light layer read as stripes. */
  float d = (uv.x - bx) / (halfW * (1.0 + yt * 1.8));
  // 2.772589 = 4·ln2, so the beam is at 1/16 of peak one half-width out.
  float across = exp(-d * d * 2.772589);
  float shimmer = 1.0 + 0.035 * sin(u_time * 0.41 + phase * 1.7);
  sum += across * along * shimmer;
}

void main() {
  if (u_fade <= 0.0) discard;
  vec2 uv = gl_FragCoord.xy / u_res;
  float yt = 1.0 - uv.y;          // 0 at the top edge, 1 at the bottom
  float ar = u_res.x / u_res.y;

  float sum = 0.0;
${beams}
  /* Saturating rather than summing: two beams that cross stay light, they do
     not stack into a white patch, and no pixel ever passes SHAFT_PEAK. The
     rate is 2.6 rather than 1.8 so that ONE beam alone already sits near its
     own peak. A lone shaft has to be as bright as a crossing, or the picture
     rewards the crowded middle and starves the edges. */
  float shaftN = 1.0 - exp(-sum * 2.6);
  float shaft = shaftN * SHAFT_PEAK * u_shaft;

  /* ⛔ THE NET IS THE ZERO SET OF THE WAVES, NOT THEIR BRIGHT HALF. Two
     earlier shapes both failed the same way and it is worth naming why. A
     PRODUCT of sines raised to a power scales the whole field by whatever its
     real crest happens to be (never 1), so the net came out at 3.7% of white
     and could not be seen. A smoothstep over the crests fixed the brightness
     and produced round blotches, because the LEVEL SETS of a smooth
     low-frequency field are blobs: clouds, not caustics.

     A caustic is a CURVE: light folded onto a line. Sum four plane waves and
     take the thin band around where the sum crosses zero, and the curves
     interlock into the net a pool floor shows, at the cell size the waves set.
     The 0.55 is the rib's width in wave units and the cube is its edge. */
  vec2 q = vec2(uv.x, uv.y / ar) * (6.2831853 / CELL);
  float dr = u_time * DRIFT * (6.2831853 / CELL);
  float w = sin(q.x + dr)
          + sin(q.y * 1.07 - dr * 0.8)
          + sin((q.x + q.y) * 0.68 - dr * 0.6)
          + sin((q.x - q.y) * 0.61 + dr * 0.9);
  float rib = max(0.0, 1.0 - abs(w) * 0.55);
  rib = rib * rib * rib;

  /* ⚠️ IT IS CONFINED TO THE LIT WATER, at 0.72 of the shafts' own reach. A
     net that runs to the bottom edge reads as wallpaper: caustics are what the
     surface does to light NEAR the surface, so they have to run out above
     where the beams do. Once the ribs became real curves this mattered more,
     not less: a repeating figure carries much further down a frame than a
     smudge does, and the lower water has to stay open for the descent to
     read.

     ⛔ AND IT GIVES WAY UNDER A SHAFT. Caustics and shafts add into the same
     lit total, so a rib crossing a beam is the brightest pixel in the frame
     and it is the one that decides whether the top of the water washes out.
     Fading the net to 45% inside a beam holds the ceiling under 28% of white
     AND is what really happens: a bright shaft is the light on its way down,
     not the pattern it draws when it lands. */
  float caust = rib * smoothstep(0.72 * u_reach, 0.0, yt)
              * CAUSTIC_PEAK * u_caustic * (1.0 - 0.55 * shaftN);

  // A pocket of light for the phone: centred a little ABOVE the frame's middle
  // so the darkening reads as the corners going away, not as a spotlight.
  vec2 dv = vec2(uv.x - 0.5, (uv.y - 0.56) / ar);
  // A long ramp, not a ring: it has to read as the frame having depth, never
  // as a circle drawn on it.
  float vig = smoothstep(0.18, 0.66, length(dv)) * VIGNETTE_PEAK * u_fade;

  float l = clamp(shaft + caust, 0.0, 1.0) * u_fade;
  float lit = l * (1.0 - vig);
  float a = lit + vig;
  if (a <= 0.0008) discard;
  outColor = vec4(u_tint * (lit / a), a);
}`;
}

function particleVertSource(): string {
  const nearLo = layerScale(0).toFixed(4);
  const nearSpan = (layerScale(1) - layerScale(0)).toFixed(4);
  const parLo = particleParallax(0).toFixed(4);
  const parSpan = (particleParallax(1) - particleParallax(0)).toFixed(4);
  return `#version 300 es
precision highp float;
in vec4 a_p;      // x, y (fractions of the frame), layer, size in CSS px
in float a_kind;  // 0 mote, 1 bubble
uniform vec2 u_res;
uniform float u_time, u_scroll, u_fade, u_bright, u_dpr;
out float v_a;
out float v_kind;
void main() {
  float layer = a_p.z;
  float near = ${nearLo} + ${nearSpan} * layer;
  // Motes hang and sway; bubbles also rise, 10 to 25 CSS px a second.
  float sway = sin(u_time * (0.30 + layer * 0.45) + a_p.x * 23.0)
             * (0.004 + layer * 0.006);
  float rise = a_kind > 0.5
    ? u_time * (10.0 + layer * 15.0) * u_dpr / u_res.y
    : 0.0;
  /* ⚠️ THE PAGE GOES DOWN, SO THESE GO UP. That is the whole read: the visitor
     sinks PAST them. The share is per particle — nearer things move more. */
  float par = u_scroll * ${PARTICLE_SCROLL_SPAN.toFixed(1)}
            * (${parLo} + ${parSpan} * layer);
  float y = fract(a_p.y + rise + par);
  float x = fract(a_p.x + sway);
  // Fade at the wrap so a recycled particle does not pop into the frame.
  float edge = smoothstep(0.0, 0.05, y) * smoothstep(0.0, 0.05, 1.0 - y);
  gl_Position = vec4(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = a_p.w * near * u_dpr;
  // Raised from 0.50/0.40: at those a bubble on a 1440 frame was a speck the
  // owner would not find, which is the same complaint the whole lane exists for.
  v_a = u_fade * u_bright * edge * near * (a_kind > 0.5 ? 0.66 : 0.54);
  v_kind = a_kind;
}`;
}

const PARTICLE_FRAG = `#version 300 es
precision highp float;
in float v_a;
in float v_kind;
uniform vec3 u_tint;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d) * 2.0;
  float core = 1.0 - smoothstep(0.25, 1.0, r);
  // A bubble is a shell, not a dot: dim inside, bright on the rim.
  float rim = v_kind > 0.5
    ? smoothstep(0.55, 0.78, r) * (1.0 - smoothstep(0.78, 1.0, r))
    : 0.0;
  /* ⚠️ THE BUBBLE'S CORE IS HELD DOWN, THE MOTE'S IS NOT. Both used to carry
     the same 0.75 core, so raising the alpha enough to see a bubble at all
     turned it into a filled dot the same shape as a mote. 0.22 against a 1.4
     rim is the shell the brief asks for: a bright ring with the water still
     showing through the middle. */
  float a = v_a * (core * (v_kind > 0.5 ? 0.22 : 0.75) + rim * 1.4);
  if (a <= 0.002) discard;
  outColor = vec4(u_tint, a);
}`;

/** `#rrggbb` to 0..1 rgb. Returns null on anything else. */
function parseHexRgb(value: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export type LightPass = {
  draw: (progress: number, seconds: number) => void;
  resize: (deviceW: number, deviceH: number, dpr: number) => void;
  destroy: () => void;
};

/**
 * Builds the light layer in an existing context. `ground` is the fallback for
 * the water's colour if the token cannot be read.
 *
 * ⚠️ THE LIGHT'S COLOUR COMES FROM THE TOKENS, like the checker's blue: white
 * pulled a little toward `--landing-blue`, because pure white on Klein reads
 * grey and cold rather than like sun through water.
 */
function createLightPass(
  gl: WebGL2RenderingContext,
  ground: readonly [number, number, number],
): LightPass | null {
  const lv = compile(gl, gl.VERTEX_SHADER, LIGHT_VERT);
  const lf = compile(gl, gl.FRAGMENT_SHADER, lightFragSource());
  const pv = compile(gl, gl.VERTEX_SHADER, particleVertSource());
  const pf = compile(gl, gl.FRAGMENT_SHADER, PARTICLE_FRAG);
  const lightProg = lv && lf ? gl.createProgram() : null;
  const dotProg = pv && pf ? gl.createProgram() : null;
  if (!lv || !lf || !pv || !pf || !lightProg || !dotProg) return null;
  gl.attachShader(lightProg, lv);
  gl.attachShader(lightProg, lf);
  gl.linkProgram(lightProg);
  gl.attachShader(dotProg, pv);
  gl.attachShader(dotProg, pf);
  gl.linkProgram(dotProg);
  if (
    !gl.getProgramParameter(lightProg, gl.LINK_STATUS) ||
    !gl.getProgramParameter(dotProg, gl.LINK_STATUS)
  ) {
    return null;
  }

  const water =
    (typeof getComputedStyle === "function"
      ? parseHexRgb(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--landing-blue",
          ),
        )
      : null) ?? ground;
  const tint: [number, number, number] = [
    1 - (1 - water[0]) * TINT_TOWARD_WATER,
    1 - (1 - water[1]) * TINT_TOWARD_WATER,
    1 - (1 - water[2]) * TINT_TOWARD_WATER,
  ];

  const emptyVao = gl.createVertexArray();

  const particles = buildParticles();
  const dotVao = gl.createVertexArray();
  gl.bindVertexArray(dotVao);
  const dotVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, dotVbo);
  gl.bufferData(gl.ARRAY_BUFFER, particles, gl.STATIC_DRAW);
  const aP = gl.getAttribLocation(dotProg, "a_p");
  const aKind = gl.getAttribLocation(dotProg, "a_kind");
  gl.enableVertexAttribArray(aP);
  gl.vertexAttribPointer(aP, 4, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(aKind);
  gl.vertexAttribPointer(aKind, 1, gl.FLOAT, false, 20, 16);
  gl.bindVertexArray(null);
  const dotCount = particles.length / 5;

  const lu = (n: string) => gl.getUniformLocation(lightProg, n);
  const du = (n: string) => gl.getUniformLocation(dotProg, n);
  const uL = {
    res: lu("u_res"),
    time: lu("u_time"),
    fade: lu("u_fade"),
    reach: lu("u_reach"),
    shaft: lu("u_shaft"),
    caustic: lu("u_caustic"),
  };
  const uD = {
    res: du("u_res"),
    time: du("u_time"),
    scroll: du("u_scroll"),
    fade: du("u_fade"),
    bright: du("u_bright"),
    dpr: du("u_dpr"),
  };
  gl.useProgram(lightProg);
  gl.uniform3f(lu("u_tint"), tint[0], tint[1], tint[2]);
  gl.useProgram(dotProg);
  gl.uniform3f(du("u_tint"), tint[0], tint[1], tint[2]);

  let devW = 1;
  let devH = 1;
  let dpr = 1;

  return {
    resize(w, h, ratio) {
      devW = w;
      devH = h;
      dpr = ratio;
    },
    draw(progress, seconds) {
      const fade = lightEnvelope(progress);
      if (fade <= 0) return;
      const depth = lightDepth(progress);

      /* ⛔ THE FULLSCREEN PASS REPLACES, IT DOES NOT BLEND. The context is
         `premultipliedAlpha: false`, so what this canvas stores is composited
         as `C·A + bg·(1 − A)` — and that is exactly the pixel the shader
         solves for. Blending it into a cleared framebuffer first would
         pre-multiply the colour a second time and throw the answer away. It is
         the first draw of the frame and covers the frame, so there is nothing
         under it to blend WITH. */
      gl.disable(gl.BLEND);
      gl.useProgram(lightProg);
      gl.bindVertexArray(emptyVao);
      gl.uniform2f(uL.res, devW, devH);
      gl.uniform1f(uL.time, seconds);
      gl.uniform1f(uL.fade, fade);
      gl.uniform1f(uL.reach, shaftReach(depth));
      gl.uniform1f(uL.shaft, shaftIntensity(depth));
      gl.uniform1f(uL.caustic, causticIntensity(depth));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.BLEND);

      gl.useProgram(dotProg);
      gl.bindVertexArray(dotVao);
      gl.uniform2f(uD.res, devW, devH);
      gl.uniform1f(uD.time, seconds);
      gl.uniform1f(uD.scroll, progress);
      gl.uniform1f(uD.fade, fade);
      gl.uniform1f(uD.bright, moteBrightness(depth));
      gl.uniform1f(uD.dpr, dpr);
      gl.drawArrays(gl.POINTS, 0, dotCount);
    },
    destroy() {
      gl.deleteProgram(lightProg);
      gl.deleteProgram(dotProg);
      gl.deleteBuffer(dotVbo);
      gl.deleteVertexArray(dotVao);
      gl.deleteVertexArray(emptyVao);
    },
  };
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/**
 * Bakes the strip: ONE CANVAS PER PASS, each carrying [label, ...logos] with
 * the brands in that pass's own order.
 *
 * The canvas is sized to the run's WORLD aspect ratio so nothing is stretched:
 * one run spans `runLength` world units along the band and `2·halfWidth`
 * across, and the atlas keeps that same ratio at higher resolution.
 *
 * ⚠️ IT USED TO BAKE ONE RUN AND LET `WRAP_S = REPEAT` TILE IT. That is the
 * whole of the owner's *"I'm seeing the same logos on each line"*: the strip's
 * `u` advances by exactly `runsPerTurn` per turn, so a tiled run puts the same
 * texels at the same angle on every turn, and the near half — a fixed half-turn
 * of `t` — could only ever reach a fixed half of the run. `passes` differently
 * ordered runs, picked per fragment from `floor(u)`, break both. See
 * `brand-ribbon-sequence.ts` for the ordering and the invariants it holds.
 */
export function drawRunAtlas(
  images: readonly (HTMLImageElement | null)[],
  brands: readonly Brand[],
  label: string,
  cfg: HelixConfig,
  /**
   * The label's font family list. The site's type ruling (DESIGN.md, owner
   * 2026-09-03) puts small marketing labels in PP Mondwest, the pixel serif —
   * never mono, which is reserved for technical readouts. The caller resolves
   * `--font-pixel` and waits for the face to load before baking.
   */
  labelFontFamily = "ui-monospace, SFMono-Regular, Menlo, monospace",
): HTMLCanvasElement[] | null {
  const arcPerTurn = Math.hypot(2 * Math.PI * cfg.radius, cfg.pitch);
  const runLength = arcPerTurn / cfg.runsPerTurn;
  const height = Math.round((cfg.atlasWidth * 2 * cfg.halfWidth) / runLength);

  const slots = LABEL_SLOTS + brands.length;
  const slotW = cfg.atlasWidth / slots;
  const orders = ribbonPassOrder({
    brands: brands.length,
    passes: Math.max(1, Math.round(cfg.passes)),
    labelSlots: LABEL_SLOTS,
    // The adjacency rule needs the winding: at 0.9 runs per turn the pass below
    // is slid 2.1 slots, so "the same slot on the next pass" is not the pair
    // the visitor sees stacked. See `turnJoins`.
    runsPerTurn: cfg.runsPerTurn,
  });
  if (orders.length === 0) return null;

  const text = label.toUpperCase();
  const budget = slotW * LABEL_SLOTS * 0.9;
  /**
   * ⚠️ THE LABEL IS MEASURED AND SHRUNK TO FIT, NOT TRUSTED TO. `labelScale` is
   * a fraction of the BAND'S WIDTH, and the band is proportionally much thicker
   * on a phone — so the same 0.3 that reads well at 1440 produced a label 1660
   * atlas pixels wide inside a 910-pixel slot at 375. It did not overlap the
   * logos; it ran off the LEFT EDGE OF THE ATLAS and the word "USED" was simply
   * cut away, on every pass, at every scroll position. Nothing about that is
   * visible in the config, which is why the fit is computed here instead.
   *
   * It is measured ONCE and reused: every pass carries the same label at the
   * same slot, so a per-pass fit could only produce passes whose labels differ
   * in size from each other.
   */
  let fontPx = Math.round(height * cfg.labelScale);
  let fitted = false;

  const out: HTMLCanvasElement[] = [];
  for (const order of orders) {
    const canvas = document.createElement("canvas");
    canvas.width = cfg.atlasWidth;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.clearRect(0, 0, cfg.atlasWidth, height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#04123B";

    const setFont = () => {
      ctx.font = `400 ${fontPx}px ${labelFontFamily}`;
      ctx.letterSpacing = `${Math.round(fontPx * 0.1)}px`;
    };
    setFont();
    if (!fitted) {
      while (fontPx > 8 && ctx.measureText(text).width > budget) {
        fontPx -= 1;
        setFont();
      }
      fitted = true;
    }
    ctx.fillText(text, (slotW * LABEL_SLOTS) / 2, height / 2);

    // Logos are fitted, never stretched: the shorter of the two limits wins.
    const boxW = slotW * 0.74;
    const boxH = height * 0.5;
    order.forEach((brandIndex, position) => {
      const brand = brands[brandIndex];
      const img = images[brandIndex];
      if (!brand || !img || !img.naturalWidth) return;
      const cx = slotW * (LABEL_SLOTS + position + 0.5);
      const cy = height / 2;
      if (brand.tile) {
        // An app icon: drawn as the rounded square it was designed as, clipped
        // so its own background never lands on the band as a hard rectangle.
        const side = Math.min(boxW, height * 0.62);
        const r = side * 0.22;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cx - side / 2, cy - side / 2, side, side, r);
        ctx.clip();
        // Cover, so a non-square source fills the tile instead of letterboxing.
        const k = Math.max(side / img.naturalWidth, side / img.naturalHeight);
        const w = img.naturalWidth * k;
        const h = img.naturalHeight * k;
        ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
        ctx.restore();
        return;
      }
      const k = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
      const w = img.naturalWidth * k;
      const h = img.naturalHeight * k;
      ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    });
    out.push(canvas);
  }
  return out;
}

/**
 * Index order: every segment, sorted by its depth, far first.
 *
 * ⚠️ VALID ONLY WHILE NOTHING MOVES A VERTEX FAR IN Z. The centreline's `z` is
 * a function of `t` alone, so one sort at build time is correct for every
 * frame; the roll perturbs each edge by under six per cent of the radius,
 * inside one segment's step. Widen the band or shrink the radius enough and
 * this becomes a per-frame sort or a depth buffer.
 */
export function sortedSegmentIndices(segments: number, tOf: (i: number) => number) {
  const order = Array.from({ length: segments }, (_, i) => i).sort(
    (a, b) => Math.cos(tOf(a)) - Math.cos(tOf(b)),
  );
  const idx = new Uint16Array(segments * 6);
  order.forEach((seg, n) => {
    const a = seg * 2;
    idx.set([a, a + 1, a + 2, a + 2, a + 1, a + 3], n * 6);
  });
  return idx;
}

/**
 * Where the helix sits at scroll `progress`, in world units.
 *
 * At 0 the head of the band is just above the top edge; at 1 the tail is just
 * below the bottom. Both ends are computed from the projected viewport, so the
 * band cannot be "cut off" at either end and cannot leave a frame empty in the
 * middle of the track.
 */
export function helixOffset(
  progress: number,
  cfg: HelixConfig,
  viewportHeight: number,
  scale: number,
): number {
  // ⚠️ MEASURED AT THE FAR SIDE, NOT THE NEAR ONE. Perspective makes the back
  // of the cylinder cover MORE world units per screen pixel, so sizing the
  // overhang off the near pass leaves the far pass clipped at the top and
  // bottom of the frame.
  const farSpread = (cfg.cameraDistance + cfg.radius) / cfg.cameraDistance;
  const frameHalf = ((viewportHeight / 2) * farSpread) / scale;
  // The band spans y0 (head) down to y0 - turns·pitch (tail). At progress 0 the
  // TAIL sits exactly on the top edge; at 1 the HEAD sits on the bottom edge.
  const enter = cfg.turns * cfg.pitch + frameHalf;
  const exit = -frameHalf;
  return enter + (exit - enter) * progress;
}

/** The loop always spans the viewport width, whatever that width is. */
export function helixScale(viewportWidth: number, cfg: HelixConfig): number {
  return viewportWidth / (2 * cfg.radius);
}

export type HelixHandle = {
  setProgress: (p: number) => void;
  resize: () => void;
  destroy: () => void;
  /** Rolling frames-per-second, for the record. */
  readonly fps: () => number;
};

/**
 * Which half of the cylinder a canvas draws. See `u_sideSel` in the fragment
 * shader: `1` is the near pass (in front of the axis), `-1` the far one, `0`
 * the whole band.
 */
export type HelixSide = -1 | 0 | 1;

export function createHelix(
  canvas: HTMLCanvasElement,
  /** One canvas per pass of the strip — see `drawRunAtlas`. */
  atlas: readonly HTMLCanvasElement[],
  cfg: HelixConfig,
  ground: readonly [number, number, number],
  side: HelixSide = 0,
): HelixHandle | null {
  const ctx = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: false,
    powerPreference: "high-performance",
  });
  if (!ctx) return null;
  // Bound to a const so the null-narrowing survives into `resize` and `frame`;
  // TypeScript drops it across a closure boundary otherwise.
  const gl: WebGL2RenderingContext = ctx;

  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const prog = vs && fs ? gl.createProgram() : null;
  if (!vs || !fs || !prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);

  const segments = Math.round(SEGMENTS_PER_TURN * cfg.turns);
  const tMax = cfg.turns * Math.PI * 2;
  const tOf = (i: number) => (i / segments) * tMax;

  const verts = new Float32Array((segments + 1) * 4);
  for (let i = 0; i <= segments; i++) {
    const t = tOf(i);
    verts[i * 4] = t;
    verts[i * 4 + 1] = -1;
    verts[i * 4 + 2] = t;
    verts[i * 4 + 3] = 1;
  }

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
  const aT = gl.getAttribLocation(prog, "a_t");
  const aSide = gl.getAttribLocation(prog, "a_side");
  gl.enableVertexAttribArray(aT);
  gl.vertexAttribPointer(aT, 1, gl.FLOAT, false, 8, 0);
  gl.enableVertexAttribArray(aSide);
  gl.vertexAttribPointer(aSide, 1, gl.FLOAT, false, 8, 4);

  const indices = sortedSegmentIndices(segments, tOf);
  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

  /* ═══ THE STRIP IS A TEXTURE ARRAY, ONE LAYER PER PASS ══════════════════
     A run this long can ask for an 8192-wide atlas; a weak GPU that cannot
     take it would otherwise give a black band with no error at all. The same
     goes for the layer count, which is small everywhere but is still a limit.

     ⚠️ AN ARRAY AND NOT ONE TALL 2D TEXTURE, and the reason is mipmaps. Rows
     packed into a single image blur INTO EACH OTHER at the coarse levels the
     far pass reads, which would put a ghost of the turn above onto the band.
     An array texture mips each layer on its own, and it costs the same bytes
     and the same one sampler. */
  const first = atlas[0];
  if (!first) return null;
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;
  if (first.width > maxTex || first.height > maxTex) return null;
  if (atlas.length > maxLayers) return null;

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  const levels = Math.floor(Math.log2(Math.max(first.width, first.height))) + 1;
  gl.texStorage3D(
    gl.TEXTURE_2D_ARRAY,
    levels,
    gl.RGBA8,
    first.width,
    first.height,
    atlas.length,
  );
  atlas.forEach((pass, layer) => {
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      layer,
      first.width,
      first.height,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pass,
    );
  });
  // REPEAT still matters at the joins: the shader hands the sampler a
  // `fract`ed coordinate, so the bilinear tap at the very edge of a pass wraps
  // to that same pass rather than to a clamped column of its own edge texel.
  // Mipmaps keep the FAR pass crisp instead of sparkling, which is what "low
  // res" looks like in motion.
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(
    gl.TEXTURE_2D_ARRAY,
    gl.TEXTURE_MIN_FILTER,
    gl.LINEAR_MIPMAP_LINEAR,
  );
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);

  const u = (name: string) => gl.getUniformLocation(prog, name);
  const uRadius = u("u_radius");
  const uK = u("u_k");
  const uYOffset = u("u_yOffset");
  const uCamera = u("u_camera");
  const uScale = u("u_scale");
  const uHalfWidth = u("u_halfWidth");
  const uUPerT = u("u_uPerT");
  const uHalf = u("u_half");
  const uRoll = u("u_roll");
  const uUOffset = u("u_uOffset");
  const uFeather = u("u_feather");
  const uGround = u("u_ground");

  gl.uniform1f(uRadius, cfg.radius);
  gl.uniform1f(uK, cfg.pitch / (Math.PI * 2));
  gl.uniform1f(uCamera, cfg.cameraDistance);
  gl.uniform1f(uHalfWidth, cfg.halfWidth);
  gl.uniform1f(uUPerT, cfg.runsPerTurn / (Math.PI * 2));
  gl.uniform1f(u("u_rollAmp"), cfg.rollAmplitude);
  gl.uniform1f(u("u_rollFreq"), cfg.rollWaves);
  gl.uniform1f(u("u_tMax"), cfg.turns * Math.PI * 2);
  gl.uniform1f(uFeather, EDGE_FEATHER);
  gl.uniform1f(u("u_sideSel"), side);
  gl.uniform1f(u("u_passes"), Math.max(1, atlas.length));
  gl.uniform3f(uGround, ground[0], ground[1], ground[2]);
  gl.uniform1i(u("u_atlas"), 0);

  gl.enable(gl.BLEND);
  /* ⚠️ SEPARATE ALPHA, AND IT IS NOT COSMETIC. `blendFunc(SRC_ALPHA,
     ONE_MINUS_SRC_ALPHA)` applies to the ALPHA channel too, so a translucent
     draw over a cleared framebuffer stores `a·a`, not `a` — a 12% layer lands
     at 1.6% and the browser then composites that. The band never noticed
     because it is opaque where it matters; the water layer is nothing but
     translucent, and this cost a full debugging round. `ONE, ONE_MINUS_SRC_ALPHA`
     is the standard accumulate, and it is identical for an opaque source. */
  gl.blendFuncSeparate(
    gl.SRC_ALPHA,
    gl.ONE_MINUS_SRC_ALPHA,
    gl.ONE,
    gl.ONE_MINUS_SRC_ALPHA,
  );
  gl.disable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);

  /* ⚠️ THE LIGHT BELONGS TO THE FAR HALF, AND ONLY TO IT. The near half is
     drawn OVER the phone (portalled to <body> at z-41), so a fullscreen layer
     there would wash across the phone and put the water in front of it. The
     far canvas sits behind everything in the frame, which is where water with
     light in it goes. `side === -1` is exactly that canvas.

     ⛔ AND IT SHARES THIS CONTEXT. See `createLightPass`: a second canvas here
     would cost a WebGL context the page does not have to give. */
  const light = side === -1 ? createLightPass(gl, ground) : null;

  /**
   * Reduced motion freezes the shafts, the caustics and the drift of the motes
   * at one phase. The DEPTH coupling still applies — that is scroll position,
   * not animation, and a visitor who asked for no motion still gets the light
   * dimming as the water gets deeper.
   */
  const frozen =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let cssW = 1;
  let cssH = 1;
  let scale = 1;
  let progress = 0;
  /**
   * ⚠️ THE RENDERED PROGRESS LAGS THE SCROLL, ON PURPOSE. Driving the helix at
   * 1:1 with `scrollYProgress` welds it to the document: every pixel of scroll
   * is a pixel of band, which is precisely the "the page is the thing moving"
   * read. Chasing the target with a per-frame ease means the band keeps moving
   * for a beat after the wheel stops and overshoots into a settle, so it reads
   * as an object with its own weight sitting in a frame that does not move.
   */
  let shown = 0;
  let seeded = false;
  let raf = 0;
  let dirty = true;
  let t0 = 0;
  let frames = 0;
  let fpsWindowStart = 0;
  let fps = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    cssW = Math.max(1, rect.width);
    cssH = Math.max(1, rect.height);
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    scale = helixScale(cssW, cfg);
    gl.viewport(0, 0, w, h);
    light?.resize(w, h, dpr);
    // ⚠️ `resize` runs from a listener, not from `frame`, so the current
    // program is whichever one the last frame left bound — the light's, not
    // the band's. Uniforms go to the CURRENT program, so say which.
    gl.useProgram(prog);
    gl.uniform1f(uScale, scale);
    gl.uniform2f(uHalf, cssW / 2, cssH / 2);
    dirty = true;
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    if (fpsWindowStart === 0) fpsWindowStart = now;
    frames++;
    if (now - fpsWindowStart >= 500) {
      fps = (frames * 1000) / (now - fpsWindowStart);
      frames = 0;
      fpsWindowStart = now;
    }
    if (!seeded) {
      shown = progress;
      seeded = true;
    }
    const delta = progress - shown;
    if (Math.abs(delta) > 1e-5) {
      shown += delta * 0.11;
      dirty = true;
    } else if (shown !== progress) {
      shown = progress;
      dirty = true;
    }
    /* ⚠️ THE BAND ALONE REDRAWS ONLY WHEN THE SCROLL MOVES, AND THE WATER
       CANNOT. Shafts sway, caustics drift and bubbles rise with the page
       standing still, so the far canvas keeps drawing for as long as the light
       is up — and stops again the moment the envelope closes, which is at both
       seams and everywhere outside the track. Reduced motion never animates:
       its phase is frozen, so the dirty flag is the whole schedule again. */
    const lit = light !== null && !frozen && lightEnvelope(progress) > 0;
    if (!dirty && !lit) return;
    dirty = false;
    if (t0 === 0) t0 = now;
    const seconds = frozen ? FROZEN_PHASE : (now - t0) / 1000;
    gl.clear(gl.COLOR_BUFFER_BIT);
    // First in the frame, under the far half of the band: the water itself.
    light?.draw(progress, seconds);
    gl.useProgram(prog);
    gl.uniform1f(uYOffset, helixOffset(shown, cfg, cssH, scale));
    // Roll and content slide are driven by the SAME lagged value, so the twist
    // and the descent stay in phase with each other while both lag the page.
    gl.uniform1f(uRoll, shown * cfg.rollDrift);
    gl.uniform1f(uUOffset, shown * cfg.contentDrift);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
  }

  resize();
  raf = requestAnimationFrame(frame);

  return {
    setProgress(p) {
      progress = p;
      dirty = true;
    },
    resize,
    destroy() {
      cancelAnimationFrame(raf);
      light?.destroy();
      gl.deleteProgram(prog);
      gl.deleteTexture(tex);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      gl.deleteVertexArray(vao);
      // ⛔ THE GPU OBJECTS GO; THE CONTEXT GOES ONLY WITH THE CANVAS.
      //
      // Giving the context back still matters: deleting the objects does not
      // free the context itself, it lives until the canvas is collected, and
      // Chrome caps live WebGL contexts per page and evicts the OLDEST when
      // the cap is hit — which is the hero's water, born lost over and over in
      // the owner's tab (2026-09-03: "the hero water dragging effect is still
      // not back"). Two canvases per helix made that twice as fast.
      //
      // ⚠️ BUT IT WAS UNCONDITIONAL, AND THAT IS THE REGRESSION `UnderwaterGrid`
      // AND `HallOfFameField` BOTH CARRY A NOTE ABOUT. A canvas hands out ONE
      // context for its whole life: measured in this Chromium, a canvas whose
      // context was lost this way returns that same still-lost object from
      // every later `getContext("webgl2")`, for ever, with no restore. So on
      // every path that REUSES the canvas element — React StrictMode's double
      // effect, a Fast Refresh, and any re-run of `BrandRibbon`'s helix effect
      // that is not a `compact` flip (`reduced`, `label`, `mounted`) — killing
      // the context is killing the section, silently and permanently.
      //
      // `isConnected` is exactly that question. React removes the old canvas
      // in the commit's mutation phase, BEFORE this passive cleanup runs, so a
      // canvas that is going away for good (the keyed `compact` swap, or the
      // whole section unmounting) is already detached here and its context is
      // freed; a canvas that is merely being rebuilt is still in the document
      // and keeps the context it is about to be handed back.
      if (!canvas.isConnected) {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    },
    fps: () => fps,
  };
}
