"use client";

/**
 * The hero's water surface.
 *
 * WHY THIS SHAPE. A displacement-only overlay cannot refract the DOM — CSS has
 * no displacement primitive and SVG `feDisplacementMap` needs a live raster for
 * `in2`, which means re-encoding a data URL every frame. So the rivers are
 * DRAWN INSIDE the GL layer instead: each row's 16-tile strip is baked ONCE
 * onto a 2D canvas and uploaded as one texture (5 textures total), and a single
 * fullscreen fragment pass scrolls, displaces and lights them. One draw call
 * per frame, no framebuffer ping-pong, no per-tile draws — it holds 60fps with
 * room to spare on a MacBook.
 *
 * The tiles come from the `<img>` elements the DOM river layer already
 * rendered (`next/image`, same-origin), so the textures cost ZERO extra
 * requests and the GL layer inherits next/image's resizing.
 *
 * Until the strips are baked — and forever, if WebGL2 is missing or the visitor
 * asked for reduced motion — the DOM layer stays visible and this renders
 * nothing. `onReady` is what fades the DOM layer out.
 */

import { useCallback, useEffect, useRef } from "react";
import type { MotionValue } from "framer-motion";
import {
  addImpulse,
  createWaveField,
  stepWaveField,
  type WaveField,
} from "@/components/shadcn/ripple-overlay";
import {
  MOBILE_ROW_COUNT,
  RIVER_ROWS,
  TILES_PER_ROW,
  TILE_TEX_H,
  TILE_TEX_W,
} from "./hero-rivers-data";
import {
  HERO_HANDOFF_PAPER,
  drainStrength,
  waterlineY,
  type HeroPaperRect,
} from "./hero-tide-motion";

/**
 * `#rrggbb` → linear-ish 0..1 triple. The default framebuffer does no colour
 * conversion, so writing `0x00/255, 0x2F/255, 0xA7/255` lands the exact byte
 * the DOM paints — which is the whole point, since a shader pixel and a DOM
 * pixel meet along the seam of the hand-off.
 */
function hexToRgb(hex: string, fallback: [number, number, number]) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] as [
    number,
    number,
    number,
  ];
}

/**
 * WHY A SIMULATION AND NOT RINGS. The first version drew an analytic expanding
 * ring at every pointer sample. The owner (2026-09-03): *"right now it just
 * looks like wherever the cursor goes its just rippling out everywhere, it's
 * offputting ... it should be as if I dragged my finger across water"*. A
 * finger through water does not emit rings from every point of its path — it
 * pushes a small bow wave ahead, leaves a V-wake behind, and the whole thing
 * dies within a second. Only a real wave equation gives that for free, so the
 * surface is now a height field integrated on the CPU with the same damped
 * wave core the shadcn ripple overlay already ships (`stepWaveField`), and
 * the shader reads its GRADIENT as the refraction. Every-frame upload of a
 * 240x150 half-float texture is ~70 KB — nothing.
 */
/** Sim cell size, css px. 6 keeps 1440x900 at ~36k cells. */
const CELL_PX = 6;
/** Wave-equation substeps per rendered frame. c² is fixed inside the core at
 *  0.3, so ~3.3 px per substep; 2 substeps ≈ 400 px/s wavefront — the owner
 *  wanted the water to lag the hand ("more delay in terms of moving around"),
 *  and a slower front is exactly that lag. */
const SUBSTEPS = 2;
/** Extra per-substep damping on top of the core's 0.998. 0.982 settled in
 *  about a second and the owner called it "too minimal ... settling again
 *  should be slower"; 0.9935 lets a wake breathe for 3-4 s. */
const INTERIOR_DAMP = 0.9935;
/** Cells of "sponge" at each border so waves die instead of reflecting off the
 *  hero's edges — a reflected wake is the fastest way to look like a bathtub. */
const SPONGE_CELLS = 12;
/** Refraction, css px per unit of height gradient across one cell. */
const WAVE_PUSH = 62;
/** Height injected per frame at a finger moving 1 px/ms; capped below. */
const FINGER_GAIN = 1.1;
const FINGER_CAP = 0.9;
/** Impulse radius in cells: broad bumps make long, smooth waves — the "water"
 *  look — where tight ones make chatter. */
const FINGER_RADIUS = 3.2;
/** A tap drops a "pebble": amplitude picked at random in this range so no two
 *  taps look alike (owner: "if I tap my cursor it should create a ripple,
 *  randomize the intensity"). */
const TAP_MIN = 0.5;
const TAP_MAX = 1.6;

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;
out vec4 fragColor;

uniform sampler2D uRow0;
uniform sampler2D uRow1;
uniform sampler2D uRow2;
uniform sampler2D uRow3;
uniform sampler2D uRow4;

uniform vec2  uRes;          // css pixels
uniform float uDpr;
uniform float uTime;         // seconds
uniform float uRowCount;
uniform float uTileAspect;   // tile w / tile h
uniform float uGap;          // css px between rows
uniform vec4  uRow[5];       // x = px/sec, y = dir, z = phase (0..1), w = unused
uniform sampler2D uHeight;   // R16F height field, one texel per sim cell
uniform vec2  uGrid;         // sim cols, rows
uniform vec3  uPointer;      // xy = pointer px, z = 0..1 presence
uniform float uMotion;       // 0 = reduced motion (rivers frozen, no ripples)

// ── THE TIDE GOING OUT ─────────────────────────────────────────
// The hero's frame is pinned and the surface descends through it. ABOVE the
// line this pass paints section two's opening frame — the white panel and the
// Klein-blue one, at the exact rect the DOM puts them — so when the hero
// unpins and the word stack's own pinned frame takes over there is nothing to
// see. BELOW it the rivers keep running under the receding water.
//
// ⛔ ONE PASS, NOT A MASK. Doing the reveal with a CSS clip on the canvas
// would have cost the one thing that makes the line read as water: the
// refraction, the darkening and the foam all need to know how far below the
// surface a pixel is, which is exactly the number this shader already has.
uniform float uLine;         // surface y in css px; off-frame at rest
uniform vec4  uPaperRect;    // white panel, css px: x0, y0, x1, y1
uniform vec3  uPaperCol;     // section two's PAPER
uniform vec3  uPanelCol;     // section two's PANEL (--landing-blue)
uniform float uDrain;        // 0..1, the last of the water down the seam
uniform float uDrainX;       // the seam's x, css px

vec4 sampleRow(int row, vec2 uv) {
  if (row == 0) return texture(uRow0, uv);
  if (row == 1) return texture(uRow1, uv);
  if (row == 2) return texture(uRow2, uv);
  if (row == 3) return texture(uRow3, uv);
  return texture(uRow4, uv);
}

void main() {
  // Work in CSS pixels with y DOWN, so JS pointer coords need no flipping.
  vec2 p = vec2(gl_FragCoord.x / uDpr, uRes.y - gl_FragCoord.y / uDpr);

  // ── The surface ───────────────────────────────────────────────
  vec2 disp = vec2(0.0);

  // Ambient swell: the film reads as water before anyone touches it.
  float amb = 2.6 * uMotion;
  disp += vec2(
    sin(p.y * 0.017 + uTime * 0.85) + 0.6 * sin(p.x * 0.009 - uTime * 0.5),
    cos(p.x * 0.021 + uTime * 0.62) + 0.6 * cos(p.y * 0.011 + uTime * 0.4)
  ) * amb;

  // The simulated surface: refraction follows the height-field gradient, so
  // a bow wave bends one way and the trough behind it bends back. Central
  // differences one cell apart; the texture is LINEAR so this stays smooth
  // between cells.
  vec2 huv = p / uRes;
  vec2 texel = 1.0 / uGrid;
  float hl = texture(uHeight, huv - vec2(texel.x, 0.0)).r;
  float hr = texture(uHeight, huv + vec2(texel.x, 0.0)).r;
  float hu = texture(uHeight, huv - vec2(0.0, texel.y)).r;
  float hd = texture(uHeight, huv + vec2(0.0, texel.y)).r;
  vec2 grad = vec2(hr - hl, hd - hu) * 0.5;
  disp += grad * ${WAVE_PUSH.toFixed(1)} * uMotion;

  // A resting finger dents the surface without radiating: a static meniscus,
  // no time term, so a still pointer makes a still picture.
  vec2 pd = p - uPointer.xy;
  float pdist = length(pd) + 1e-4;
  float dent = exp(-pow(pdist / 90.0, 2.0)) * uPointer.z * uMotion;
  disp -= (pd / pdist) * dent * 6.0;

  // ── The tide's surface ────────────────────────────────────────
  // Three sines, none a multiple of another and each drifting at its own rate,
  // so the line never repeats within a viewport and never reads as a ruler:
  // one long swell, one mid wave, one short chop.
  //
  // ⚠️ THE AMPLITUDE IS CAPPED AT 9px, AND THAT IS A CONSTRAINT AND NOT A
  // TASTE CALL. The blue film and the four scrims are DOM layers ABOVE this
  // canvas (see the file header — contrast under the heading must not depend
  // on whether GL booted), and a DOM layer can only be clipped by a STRAIGHT
  // edge. So the DOM tint stops at the line's MEAN while the water stops at
  // the line itself, and every pixel between the two is tinted when it should
  // not be, or the reverse — scallops of the wrong brightness marching along
  // the surface. Two things keep that under the noise floor: this cap, and the
  // ~34px soft mask HeroRivers feathers the tint edge with, which spreads
  // the disagreement over four times the distance it happens in.
  float wob =
      sin(p.x * 0.0067 + uTime * 0.53) * 4.4
    + sin(p.x * 0.0125 + uTime * 0.90) * 3.0
    + sin(p.x * 0.0310 - uTime * 1.37) * 1.6;
  float lineY = uLine + wob * uMotion;
  float below = p.y - lineY;                 // > 0 is under the water
  // How close to the surface, 1 at the line and gone by ~30px down. Water is
  // thin at its edge, so this is where the bending and the darkening live.
  float near = exp(-max(below, 0.0) / 30.0);

  // Near-surface refraction: the last centimetre of water shears what is under
  // it sideways and lifts it slightly, which is why a receding tide looks like
  // it is dragging the sea bed with it.
  disp.x += sin(p.y * 0.09 + uTime * 2.1) * 11.0 * near * uMotion;
  disp.y += near * 6.0;

  // ── The rivers, sampled THROUGH the surface ───────────────────
  vec2 sp = p + disp;

  float bandH = uRes.y / uRowCount;
  float row = clamp(floor(sp.y / bandH), 0.0, uRowCount - 1.0);
  float tileH = bandH - uGap;
  float vy = (sp.y - row * bandH - uGap * 0.5) / tileH;

  vec3 ink = vec3(0.008, 0.031, 0.082);
  vec3 col = ink;

  if (vy >= 0.0 && vy <= 1.0) {
    vec4 cfg = uRow[int(row)];
    float tileW = tileH * uTileAspect;
    float stripW = tileW * ${TILES_PER_ROW.toFixed(1)};
    float travel = cfg.y * uTime * cfg.x * uMotion;
    float u = (sp.x + travel + cfg.z * stripW) / stripW;
    col = sampleRow(int(row), vec2(fract(u), vy)).rgb;
  }

  // Surface light: where the film is steep it catches the key light. This is
  // the only tint the GL layer adds — the blue and the copy scrim are DOM
  // layers above, so contrast is identical whether or not GL ever booted.
  float slope = clamp(length(grad) * 3.2 + length(disp) / 40.0, 0.0, 1.0);
  col += vec3(0.42, 0.63, 0.95) * slope * 0.13;
  // and a matching darkening in the troughs, so the glint has somewhere to sit
  col *= 1.0 - slope * 0.07;

  // ── Under the receding surface ────────────────────────────────
  // Shallow water is DARKER, not lighter: less of it between the eye and the
  // thumbnails means less scattered light coming back, and the shadow the
  // surface casts on what it is about to uncover is most of what sells the
  // line as a physical edge rather than a wipe.
  col *= 1.0 - 0.5 * near;
  // Foam: a soft band under the crest, broken up by two beating sines so it
  // is lace rather than a stroke.
  float foam = smoothstep(9.0, 0.0, below) * step(0.0, below);
  float lace = 0.55 + 0.45 * sin(p.x * 0.060 + uTime * 1.9)
                          * sin(p.x * 0.017 - uTime * 0.8);
  col = mix(col, vec3(0.86, 0.93, 1.00), foam * lace * 0.55);

  // ── Section two's opening frame, above the line ───────────────
  // ⛔ EXACTLY THE RECT THE DOM DRAWS, IN EXACTLY ITS COLOURS. HeroRivers
  // measures its own replica element and hands the rect over, so the shader
  // cannot disagree with the DOM about where the seam is — and the DOM replica
  // is what a visitor without WebGL2 sees, so the two have to be the same
  // picture or the hand-off depends on which layer booted.
  vec3 dry = (p.x >= uPaperRect.x && p.x < uPaperRect.z &&
              p.y >= uPaperRect.y && p.y < uPaperRect.w)
             ? uPaperCol : uPanelCol;
  // ~1.5px of blend, so the wobbling line is not a staircase at DPR 1.
  col = mix(dry, col, smoothstep(-0.75, 0.75, below));

  // The crest itself sits ON the boundary and so is added after the mix: a
  // thin bright highlight where the surface catches the key light. Off-frame
  // at rest, because below is then far from zero everywhere.
  col += vec3(0.75, 0.88, 1.00) * smoothstep(2.4, 0.0, abs(below - 1.0)) * 0.9;

  // ── The last of it, down the seam ─────────────────────────────
  // The final tenth of the tide. A thin ribbon wandering down the boundary
  // between the two panels, narrowing as it falls, with a few drops running
  // ahead of it — and then nothing.
  if (uDrain > 0.0) {
    float wig = sin(p.y * 0.055 + uTime * 3.1) * 2.2
              + sin(p.y * 0.021 - uTime * 1.7) * 3.4;
    float w = mix(3.4, 0.6, clamp(p.y / uRes.y, 0.0, 1.0)) * uDrain;
    float ribbon = smoothstep(w, 0.0, abs(p.x - uDrainX - wig))
                 * smoothstep(uRes.y, uRes.y * 0.25, p.y);
    float drops = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float ph = fract(uTime * (0.55 + fi * 0.17) + fi * 0.37);
      vec2 dp = vec2(p.x - uDrainX - wig * 0.6, (p.y - ph * uRes.y) * 0.55);
      drops += smoothstep(3.2 + fi * 0.5, 0.0, length(dp));
    }
    float ink = clamp(ribbon + drops, 0.0, 1.0) * uDrain;
    col = mix(col, uPanelCol * 0.55 + vec3(0.10, 0.24, 0.42), ink * 0.9);
    col += vec3(0.55, 0.75, 1.00) * ink * 0.25;
  }

  fragColor = vec4(col, 1.0);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    // Silent failure here means "the hero has no water and nobody knows why",
    // which is exactly how this shipped broken once. Say so.
    console.warn("[hero-water] shader did not compile", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export interface WaterRiverCanvasProps {
  /** Rows of `<img>` elements the DOM layer rendered, in strip order. */
  getRowImages: () => (HTMLImageElement | null)[][];
  /** Fired once the strips are baked and the first frame is on screen. */
  onReady: () => void;
  /** Reduced motion: rivers frozen, no ripples, no ambient swell. */
  reducedMotion: boolean;
  /**
   * The GPU took the context away (`webglcontextlost` — too many contexts
   * after a run of hot reloads, a GPU reset, a backgrounded tab). The parent
   * shows the DOM rivers again and remounts this canvas so the water comes
   * back on its own instead of needing a hard refresh (owner, 2026-09-03:
   * "the water effect on hero keeps deactivating ... i have to hard refresh
   * to get it back").
   */
  onLost?: () => void;
  /**
   * The tide, 0..1. A `MotionValue` and NOT a prop the parent re-renders with:
   * the whole effect below — context, program, five baked strip textures — is
   * keyed on this component's deps, so a value that changed identity on every
   * scroll frame would re-bake the rivers sixty times a second. The render
   * loop reads it directly instead, which is also how it stays a scroll-driven
   * animation rather than a React one.
   */
  tide?: MotionValue<number>;
  /**
   * Section two's white panel, in stage css px — measured from the DOM replica
   * so the shader and the DOM cannot disagree about the seam. A function, for
   * the same stable-identity reason as `tide`.
   */
  getPaperRect?: () => HeroPaperRect | null;
}

export default function WaterRiverCanvas({
  getRowImages,
  onReady,
  reducedMotion,
  onLost,
  tide,
  getPaperRect,
}: WaterRiverCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointer = useRef({ x: -9999, y: -9999, presence: 0, target: 0 });
  // Where the finger was on the previous SAMPLE, so the render loop can turn
  // pointer motion into a directed push (velocity = this frame - last frame).
  const lastPointer = useRef({ x: 0, y: 0, t: 0, seen: false });
  // Motion accumulated since the last rendered frame: the loop drains it into
  // the sim as one impulse, so a 240 Hz mouse does not inject 4x the water.
  const pending = useRef({ dx: 0, dy: 0, x: 0, y: 0, has: false });
  // Taps queued for the render loop: x, y in css px plus a random amplitude.
  const taps = useRef<{ x: number; y: number; amp: number }[]>([]);

  const track = useCallback(
    (x: number, y: number) => {
      pointer.current.x = x;
      pointer.current.y = y;
      pointer.current.target = 1;
      if (reducedMotion) return;
      const prev = lastPointer.current;
      if (prev.seen) {
        const q = pending.current;
        q.dx += x - prev.x;
        q.dy += y - prev.y;
        q.x = x;
        q.y = y;
        q.has = true;
      }
      lastPointer.current = { x, y, t: performance.now(), seen: true };
    },
    [reducedMotion],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    if (!canvas || !parent) return;

    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    // No WebGL2 (or a blocked context): the DOM river layer stays as-is.
    if (!gl) return;

    // A lost context leaves a blank canvas over the faded-out DOM layer — an
    // empty hero — so hand the failure up at once. preventDefault tells the
    // browser we want a restore, but the parent remounts us anyway, which is
    // the same recovery for every cause.
    const onContextLost = (e: Event) => {
      e.preventDefault();
      console.warn("[hero-water] WebGL context lost — remounting the water layer");
      onLost?.();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = vs && fs ? gl.createProgram() : null;
    if (!vs || !fs || !prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("[hero-water] link failed", gl.getProgramInfoLog(prog));
      return;
    }
    gl.useProgram(prog);

    // Fullscreen triangle — one vertex fewer than a quad and no diagonal seam.
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const U = (name: string) => gl.getUniformLocation(prog, name);
    const uRes = U("uRes");
    const uDpr = U("uDpr");
    const uTime = U("uTime");
    const uRowCount = U("uRowCount");
    const uTileAspect = U("uTileAspect");
    const uGap = U("uGap");
    const uRow = U("uRow[0]");
    const uGrid = U("uGrid");
    const uPointer = U("uPointer");
    const uMotion = U("uMotion");
    const uLine = U("uLine");
    const uPaperRect = U("uPaperRect");
    const uDrain = U("uDrain");
    const uDrainX = U("uDrainX");

    // Section two's two colours, read from the same custom property the DOM
    // paints with, once. `--landing-blue` is `#002FA7` in `app/globals.css`;
    // the fallback is that value so a theme that has not applied yet cannot
    // put a different blue on the boundary for a frame.
    const panelHex = getComputedStyle(document.documentElement)
      .getPropertyValue("--landing-blue")
      .trim();
    const panelCol = hexToRgb(panelHex, [0, 0x2f / 255, 0xa7 / 255]);
    const paperCol = hexToRgb(HERO_HANDOFF_PAPER, [1, 1, 1]);
    gl.uniform3f(U("uPanelCol"), panelCol[0], panelCol[1], panelCol[2]);
    gl.uniform3f(U("uPaperCol"), paperCol[0], paperCol[1], paperCol[2]);

    gl.uniform1f(uTileAspect, TILE_TEX_W / TILE_TEX_H);
    for (let i = 0; i < 5; i++) {
      gl.uniform1i(U(`uRow${i}`), i);
    }
    // The height field rides texture unit 5, after the five row strips.
    const HEIGHT_UNIT = 5;
    gl.uniform1i(U("uHeight"), HEIGHT_UNIT);

    // ── Bake one strip texture per row ───────────────────────────
    //
    // How many rows this visit will ever draw is decided ONCE, here. The DOM
    // layer hides rows 4-5 below 640px (`display:none`, so their lazy tiles
    // never load and there is nothing to bake), and a viewport that crosses
    // 640px mid-visit is not worth a re-bake — it just keeps the row count it
    // booted with, which reads as taller rows rather than as a defect.
    const rowsUsed =
      parent.clientWidth < 640 ? MOBILE_ROW_COUNT : RIVER_ROWS.length;
    const textures: WebGLTexture[] = [];
    const rowImages = getRowImages();
    // A strip is TILES_PER_ROW tiles wide, and TILES_PER_ROW grows with the
    // thumbnail count. Past MAX_TEXTURE_SIZE the upload silently produces a
    // blank texture, so shrink the tile instead — a slightly softer wall beats
    // a black one, and this is the only failure mode that scales with content.
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const texScale = Math.min(1, maxTex / (TILE_TEX_W * TILES_PER_ROW));
    const tileW = Math.floor(TILE_TEX_W * texScale);
    const tileH = Math.floor(TILE_TEX_H * texScale);

    const bake = () => {
      const strip = document.createElement("canvas");
      strip.width = tileW * TILES_PER_ROW;
      strip.height = tileH;
      const ctx = strip.getContext("2d");
      if (!ctx) return false;

      for (let r = 0; r < rowsUsed; r++) {
        ctx.clearRect(0, 0, strip.width, strip.height);
        const imgs = rowImages[r] ?? [];
        for (let k = 0; k < TILES_PER_ROW; k++) {
          const img = imgs[k];
          if (!img || !img.naturalWidth) return false;
          // object-fit: cover, so mixed source aspects all read as 9:16 reels.
          const scale = Math.max(
            tileW / img.naturalWidth,
            tileH / img.naturalHeight,
          );
          const dw = img.naturalWidth * scale;
          const dh = img.naturalHeight * scale;
          ctx.drawImage(
            img,
            k * tileW + (tileW - dw) / 2,
            (tileH - dh) / 2,
            dw,
            dh,
          );
        }
        const tex = gl.createTexture();
        if (!tex) return false;
        gl.activeTexture(gl.TEXTURE0 + r);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, strip);
        textures.push(tex);
      }
      return true;
    };

    let raf = 0;
    let disposed = false;
    let cssW = 0;
    let cssH = 0;
    let rowCount = rowsUsed;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // ── The water itself ─────────────────────────────────────────
    let field: WaveField = createWaveField(4, 4);
    let sponge = new Float32Array(16);
    let half = new Uint16Array(16);
    const heightTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + HEIGHT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, heightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);

    const rebuildField = () => {
      const cols = Math.max(8, Math.ceil(cssW / CELL_PX) + 2);
      const rows = Math.max(8, Math.ceil(cssH / CELL_PX) + 2);
      field = createWaveField(cols, rows);
      half = new Uint16Array(cols * rows);
      // Interior damping everywhere, ramping to heavy damping at the border.
      sponge = new Float32Array(cols * rows);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const edge = Math.min(x, y, cols - 1 - x, rows - 1 - y);
          const t = Math.min(1, edge / SPONGE_CELLS);
          sponge[y * cols + x] = INTERIOR_DAMP * (0.86 + 0.14 * t);
        }
      }
      gl.activeTexture(gl.TEXTURE0 + HEIGHT_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, heightTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, cols, rows, 0, gl.RED, gl.HALF_FLOAT, null);
      gl.uniform2f(uGrid, cols, rows);
    };

    // IEEE half from float, no lookup table: 36k conversions a frame is cheap.
    const f32 = new Float32Array(1);
    const u32 = new Uint32Array(f32.buffer);
    const toHalf = (v: number): number => {
      f32[0] = v;
      const x = u32[0];
      const sign = (x >>> 16) & 0x8000;
      let exp = ((x >>> 23) & 0xff) - 127 + 15;
      let mant = x & 0x7fffff;
      if (exp <= 0) {
        if (exp < -10) return sign;
        mant |= 0x800000;
        const shift = 14 - exp;
        return sign | ((mant + (1 << (shift - 1))) >> shift);
      }
      if (exp >= 31) return sign | 0x7c00;
      return sign | (exp << 10) | (mant >> 13);
    };

    const uploadHeight = () => {
      const { cols, rows, cur } = field;
      for (let i = 0; i < cur.length; i++) half[i] = toHalf(cur[i]);
      gl.activeTexture(gl.TEXTURE0 + HEIGHT_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, heightTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RED, gl.HALF_FLOAT, half);
    };

    /** Drain pointer motion into the sim as one directed push: a bow wave a
     *  little ahead of the finger and a trough just behind it. The wave
     *  equation turns that moving dipole into the V-wake by itself. */
    const pushWater = () => {
      const q = pending.current;
      if (!q.has) return;
      q.has = false;
      const len = Math.hypot(q.dx, q.dy);
      if (len < 0.5) return;
      const amp = Math.min(len * FINGER_GAIN * 0.06, FINGER_CAP);
      const ux = q.dx / len;
      const uy = q.dy / len;
      const cx = q.x / CELL_PX + 1;
      const cy = q.y / CELL_PX + 1;
      addImpulse(field, cx + ux * 1.6, cy + uy * 1.6, amp, FINGER_RADIUS);
      addImpulse(field, cx - ux * 1.6, cy - uy * 1.6, -amp * 0.55, FINGER_RADIUS);
      q.dx = 0;
      q.dy = 0;
    };

    /** Drop queued taps as pebbles: one volume-neutral bump each, random size. */
    const dropTaps = () => {
      const list = taps.current;
      if (!list.length) return;
      for (const t of list) {
        addImpulse(field, t.x / CELL_PX + 1, t.y / CELL_PX + 1, t.amp, FINGER_RADIUS * 1.25);
      }
      list.length = 0;
    };

    const resize = () => {
      cssW = parent.clientWidth;
      cssH = parent.clientHeight;
      rowCount = rowsUsed;
      rebuildField();
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uRes, cssW, cssH);
      gl.uniform1f(uDpr, dpr);
      gl.uniform1f(uRowCount, rowCount);
      gl.uniform1f(uGap, cssW < 640 ? 6 : 10);
      // px/sec from the row's loop duration: one loop = one full strip width.
      const bandH = cssH / rowCount;
      const stripW = (bandH - 10) * (TILE_TEX_W / TILE_TEX_H) * TILES_PER_ROW;
      const cfg = new Float32Array(5 * 4);
      RIVER_ROWS.forEach((r, i) => {
        cfg.set([stripW / r.durationSec, r.dir, r.phase, 0], i * 4);
      });
      gl.uniform4fv(uRow, cfg);
    };

    // Wait for every tile image the DOM layer rendered, then bake once.
    const flat = rowImages
      .slice(0, rowsUsed)
      .flat()
      .filter(Boolean) as HTMLImageElement[];
    if (flat.length < rowsUsed * TILES_PER_ROW) {
      console.warn("[hero-water] tiles missing", flat.length, "of", rowsUsed * TILES_PER_ROW);
      return;
    }

    let started = false;
    const start = () => {
      if (started || disposed) return;
      if (!flat.every((img) => img.complete && img.naturalWidth > 0)) return;
      if (!bake()) return;
      started = true;
      resize();
      let firstFrame = true;
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        // Scrolled past the hero: keep the rAF alive but skip the GPU work.
        if (!visible) return;
        const t = now / 1000;
        // Ease pointer presence so leaving the hero drains the lens smoothly.
        const pt = pointer.current;
        pt.presence += (pt.target - pt.presence) * 0.08;
        gl.uniform3f(uPointer, pt.x, pt.y, pt.presence);
        gl.uniform1f(uTime, reducedMotion ? 0 : t);
        gl.uniform1f(uMotion, reducedMotion ? 0 : 1);

        // ── The tide, straight from the scroll ─────────────────
        // Three uniforms a frame and no allocation, which is why the reveal
        // is a shader branch and not a mask: it costs the same as not doing
        // it. At tide 0 the line sits `HERO_WAVE_MARGIN` ABOVE the frame, so
        // this draws precisely the hero it drew before the tide existed.
        const tv = tide ? tide.get() : 0;
        gl.uniform1f(uLine, waterlineY(tv, cssH));
        gl.uniform1f(uDrain, drainStrength(tv));
        const rect = getPaperRect?.() ?? null;
        // No measurement yet: put the rect off-frame so `dry` is the blue
        // panel everywhere rather than a white half in a guessed place.
        gl.uniform4f(
          uPaperRect,
          rect ? rect.x0 : -1,
          rect ? rect.y0 : -1,
          rect ? rect.x1 : -1,
          rect ? rect.y1 : -1,
        );
        // The seam the water drains down. Side by side that is the panel
        // boundary; stacked there is no vertical seam, so it is the centre.
        gl.uniform1f(
          uDrainX,
          rect && rect.x1 < cssW ? rect.x1 : cssW * 0.5,
        );
        if (!reducedMotion) {
          dropTaps();
          pushWater();
          for (let i = 0; i < SUBSTEPS; i++) stepWaveField(field, sponge);
          uploadHeight();
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (firstFrame) {
          firstFrame = false;
          onReady();
        }
        // Reduced motion draws exactly one frame and stops.
        if (reducedMotion) cancelAnimationFrame(raf);
      };
      raf = requestAnimationFrame(loop);
    };

    // Declared before `start` runs so the loop's visibility gate is defined.
    let visible = true;
    start();
    // Images still decoding: retry on each load. The poll is the backstop for
    // the one race a `load` listener cannot cover — an image that finished
    // between reading the refs and attaching the listener, when it happens to
    // be the LAST one outstanding. Cleared the moment the strips are baked.
    const onLoad = () => {
      start();
      if (started) clearInterval(poll);
    };
    const poll = setInterval(() => {
      start();
      if (started) clearInterval(poll);
    }, 250);
    flat.forEach((img) => img.addEventListener("load", onLoad));

    const ro = new ResizeObserver(() => {
      if (started) resize();
    });
    ro.observe(parent);

    // Pause off-screen: the hero is at the top, so this matters the moment
    // someone scrolls to pricing.
    const io = new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
      },
      { threshold: 0 },
    );
    io.observe(parent);

    return () => {
      disposed = true;
      clearInterval(poll);
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      flat.forEach((img) => img.removeEventListener("load", onLoad));
      textures.forEach((t) => gl.deleteTexture(t));
      gl.deleteTexture(heightTex);
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
    // ⚠️ `tide` AND `getPaperRect` MUST BE STABLE. Both are read inside the
    // render loop, so they belong in the deps — and both would re-bake the
    // five strip textures on every scroll frame if the parent recreated them.
    // The parent supplies a `useTransform` result and a `useCallback` over a
    // ref for exactly that reason.
  }, [getRowImages, onReady, reducedMotion, onLost, tide, getPaperRect]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 h-full w-full"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        track(e.clientX - r.left, e.clientY - r.top);
      }}
      onPointerDown={(e) => {
        if (reducedMotion) return;
        const r = e.currentTarget.getBoundingClientRect();
        taps.current.push({
          x: e.clientX - r.left,
          y: e.clientY - r.top,
          amp: TAP_MIN + Math.random() * (TAP_MAX - TAP_MIN),
        });
      }}
      onPointerLeave={() => {
        pointer.current.target = 0;
        lastPointer.current.seen = false;
        pending.current.has = false;
        pending.current.dx = 0;
        pending.current.dy = 0;
      }}
    />
  );
}
