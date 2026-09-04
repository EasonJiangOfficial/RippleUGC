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
const LABEL_SLOTS = 3;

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
uniform sampler2D u_atlas;
uniform float u_feather;
uniform float u_sideSel;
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
  vec4 ink = texture(u_atlas, uv);
  vec3 col = mix(vec3(1.0), ink.rgb, ink.a);
  // Depth: the far pass sinks toward the ground colour so the turns read as
  // turns rather than as two bands crossing.
  float near = v_near * 0.5 + 0.5;
  col = mix(mix(u_ground, col, 0.62), col, near);
  outColor = vec4(col, edge);
}`;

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
 * Bakes one run of [label, ...logos] onto a 2D canvas.
 *
 * The canvas is sized to the run's WORLD aspect ratio so nothing is stretched:
 * one run spans `runLength` world units along the band and `2·halfWidth`
 * across, and the atlas keeps that same ratio at higher resolution.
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
): HTMLCanvasElement | null {
  const arcPerTurn = Math.hypot(2 * Math.PI * cfg.radius, cfg.pitch);
  const runLength = arcPerTurn / cfg.runsPerTurn;
  const height = Math.round((cfg.atlasWidth * 2 * cfg.halfWidth) / runLength);
  const canvas = document.createElement("canvas");
  canvas.width = cfg.atlasWidth;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const slots = LABEL_SLOTS + brands.length;
  const slotW = cfg.atlasWidth / slots;

  ctx.clearRect(0, 0, cfg.atlasWidth, height);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#04123B";

  /**
   * ⚠️ THE LABEL IS MEASURED AND SHRUNK TO FIT, NOT TRUSTED TO. `labelScale` is
   * a fraction of the BAND'S WIDTH, and the band is proportionally much thicker
   * on a phone — so the same 0.3 that reads well at 1440 produced a label 1660
   * atlas pixels wide inside a 910-pixel slot at 375. It did not overlap the
   * logos; it ran off the LEFT EDGE OF THE ATLAS and the word "USED" was simply
   * cut away, on every pass, at every scroll position. Nothing about that is
   * visible in the config, which is why the fit is computed here instead.
   */
  const text = label.toUpperCase();
  const budget = slotW * LABEL_SLOTS * 0.9;
  let fontPx = Math.round(height * cfg.labelScale);
  const setFont = () => {
    ctx.font = `400 ${fontPx}px ${labelFontFamily}`;
    ctx.letterSpacing = `${Math.round(fontPx * 0.1)}px`;
  };
  setFont();
  while (fontPx > 8 && ctx.measureText(text).width > budget) {
    fontPx -= 1;
    setFont();
  }
  ctx.fillText(text, (slotW * LABEL_SLOTS) / 2, height / 2);

  // Logos are fitted, never stretched: the shorter of the two limits wins.
  const boxW = slotW * 0.74;
  const boxH = height * 0.5;
  brands.forEach((brand, i) => {
    const img = images[i];
    if (!img || !img.naturalWidth) return;
    const cx = slotW * (LABEL_SLOTS + i + 0.5);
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
  return canvas;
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
  atlas: HTMLCanvasElement,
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

  // A run this long can ask for an 8192-wide atlas; a weak GPU that cannot
  // take it would otherwise give a black band with no error at all.
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (atlas.width > maxTex || atlas.height > maxTex) return null;

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  // REPEAT tiles the run along the band; mipmaps keep the FAR pass crisp
  // instead of sparkling, which is what "low res" looks like in motion.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);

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
  gl.uniform3f(uGround, ground[0], ground[1], ground[2]);
  gl.uniform1i(u("u_atlas"), 0);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);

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
    if (!dirty) return;
    dirty = false;
    gl.uniform1f(uYOffset, helixOffset(shown, cfg, cssH, scale));
    // Roll and content slide are driven by the SAME lagged value, so the twist
    // and the descent stay in phase with each other while both lag the page.
    gl.uniform1f(uRoll, shown * cfg.rollDrift);
    gl.uniform1f(uUOffset, shown * cfg.contentDrift);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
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
      gl.deleteProgram(prog);
      gl.deleteTexture(tex);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      gl.deleteVertexArray(vao);
      // ⚠️ GIVE THE CONTEXT BACK. Deleting the objects does not free the
      // context itself: it lives until the canvas is garbage-collected, and a
      // hot reload (or any remount) makes a new one first. Chrome caps live
      // WebGL contexts per page and evicts the OLDEST when the cap is hit —
      // which is the hero's water, born lost over and over in the owner's tab
      // (2026-09-03: "the hero water dragging effect is still not back").
      // Two canvases per helix made this twice as fast. The hero's own canvas
      // does the same on unmount (`WaterRiverCanvas`).
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
    fps: () => fps,
  };
}
