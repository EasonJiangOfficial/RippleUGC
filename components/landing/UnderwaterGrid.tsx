"use client";

/**
 * THE UNDERWATER GROUND for the two white sections (feature cards + Hall of
 * Fame). One canvas behind both.
 *
 * Owner, 2026-09-04, in three passes:
 *   · *"After the transition where the squares are coming in waves, there was
 *     a white section with the features and then the next section after that
 *     is the particle field. The background is white. I want to kind of do a
 *     callback to the original hero section and the ripple cursor effect over
 *     it. Are you able to create the same ripple effect with the background?
 *     ... put the cursor as if the whole white section is basically under
 *     water."*
 *   · *"on the white sections, I feel like it's like too boring right now. You
 *     know how on some websites, for example, Firecrawl ... there are lines
 *     intersecting each other in the background. I want that but I want the
 *     lines to be wiggly."*
 *   · *"make sure that for this white section I can just drag my cursor around
 *     and it looks like I'm making a ripple through water, exactly like the
 *     hero section."*
 *
 * ═══ THE SECOND PASS, AND WHAT IT CHANGED ══════════════════════════════════
 * The first pass (9cd4bcab9) landed the grid and the owner reported three
 * things against it, verbatim:
 *
 *   · *"after the transition to the features section clears that's when the
 *     wiggly lines should show, right now there's a huge white gap"* and, on
 *     a capture of the canvas's top edge riding up through a blank white
 *     viewport, *"there's still this transition problem, freeze the frame or
 *     something"*.
 *   · *"also those wiggly lines should move"*
 *   · *"the cards look like they're above the water when they should be below
 *     the water, me moving the cursor over them should distort how they look"*
 *
 * ⛔ THE FIRST IS ONE DEFECT, NOT TWO, AND IT WAS NOT AN OPACITY BUG. The
 * canvas was `position: absolute` inside this wrapper, so it BEGAN where the
 * wrapper begins — below the fold — and no fade can hide the fact that its top
 * edge has to cross the screen. On a frozen white frame that edge is the only
 * thing moving, which is exactly what "freeze the frame" is asking to stop.
 *
 * So the canvas is now `position: fixed; inset: 0`. It has no top edge to see;
 * it covers the viewport, sits above the checkerboard's frozen white frame
 * (later in the DOM, no stacking context anywhere between) and below every
 * card; and {@link gridOpacity} takes it from 0 to 1 across the
 * checkerboard's own thinning, from `STILL_AT` to `CHECKER_INK_GONE`.
 * The calm settles INTO the grid on the spot. Three consequences follow and
 * all three are load-bearing:
 *
 *   1. THE SIM IS VIEWPORT-SIZED, NOT WRAPPER-SIZED. It used to be stepped
 *      over three-to-five viewports of wrapper and capped by `MAX_SIM_CELLS`;
 *      it is now one viewport, so the hero's exact 6px cell always fits and
 *      the whole effect got cheaper rather than more expensive.
 *   2. POINTER COORDS ARE CLIENT COORDS. The field is in viewport space, so
 *      `clientX/clientY` go straight in with no rect subtraction.
 *   3. THE GRID IS ANCHORED TO THE VIEWPORT, NOT TO THE PAGE — deliberately.
 *      A ruling that scrolled would be the ONLY thing moving across a frame
 *      whose whole job is to be frozen, and would then slide under cards that
 *      are themselves pinned. What keeps it alive is the wobble's own drift
 *      and the pointer. `underwater-grid-math.ts` carries the long note.
 *
 * ⚠️ AND A FIXED CANVAS IS NOT CLIPPED BY ITS WRAPPER. The section after this
 * one paints its background in the block-background layer, i.e. UNDER every
 * positioned element, so the grid has to take itself off the screen: the same
 * pure map fades it back to 0 over the same span before this wrapper's bottom
 * reaches the fold.
 *
 * ═══ WHY THIS WRAPPER OWNS THE WHITE ══════════════════════════════════════
 * Both sections paint their own opaque `#FFFFFF`. A canvas mounted BEHIND them
 * would therefore be a canvas nobody can see — the unit would be a no-op. So
 * the wrapper takes the white ground over, and one CSS rule (below) turns its
 * two section children transparent. Nothing inside either section changes.
 *
 * ⛔ NO `overflow`, NO `isolate`, NO `transform` ON THIS WRAPPER. The feature
 * cards' entrance is a `position: sticky` stage; `overflow` of any kind makes
 * this element a scroll container and the stage sticks inside a box that never
 * scrolls, and `isolate`/`transform` would trap the stage in a stacking
 * context below the checkerboard's own sticky frame. Both failure modes are
 * documented at length in FeatureCards.tsx and both were shipped once.
 * `position: relative` with `z-index: auto` creates no stacking context, so
 * the paint order across the checkerboard hand-off is exactly what it was.
 * A `transform` here would also turn this element into the containing block
 * for the fixed canvas, which is the second reason it can never appear.
 *
 * ═══ THE PHYSICS IS THE HERO'S, NOT A LOOKALIKE ═══════════════════════════
 * Same `stepWaveField` core, same cell size, damping, sponge, finger gain and
 * impulse radius (mirrored in `underwater-grid-math.ts`, guarded by its test).
 * The only difference is what the gradient displaces: the hero refracts five
 * strips of thumbnails, this refracts a grid generated in the fragment shader
 * — and, since the second pass, the CARDS as well, through an SVG
 * `feDisplacementMap` fed from the same field. See "the cards are under the
 * water" below.
 *
 * Without WebGL2 this draws nothing at all, applies no filter, and the
 * sections are plain white — which is what they were before this existed.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";
import {
  addImpulse,
  createWaveField,
  stepWaveField,
  type WaveField,
} from "@/components/shadcn/ripple-overlay";
import {
  CAUSTIC_MAX_ALPHA,
  CAUSTIC_SLOPE_ALPHA,
  CAUSTIC_TROUGH_ALPHA,
  GRID_VERT,
  HERO_CELL_PX,
  HERO_FINGER_CAP,
  HERO_FINGER_GAIN,
  HERO_FINGER_RADIUS,
  HERO_SUBSTEPS,
  HERO_TAP_MAX,
  HERO_TAP_MIN,
  REFRACT_ENCODE,
  REFRACT_ENERGY_MIN,
  REFRACT_FPS,
  REFRACT_NEUTRAL,
  REFRACT_SCALE_PX,
  REFRACT_TILE,
  buildGridFrag,
  buildSponge,
  checkerLeadSvh,
  CHECKER_INK_GONE,
  deadTravelSvh,
  gridOpacity,
  refractScalePx,
} from "./underwater-grid-math";
import { CHECKER_TAIL_SVH, SECTION_OVERLAP_SVH } from "./FeatureCards";
import { FLIP_SHARE, STILL_AT } from "./checker-flip-grid";

/** The ground the checkerboard hands over, and the ground both sections used
 *  to paint themselves. A constant, not `bg-white`: the palette guard bans raw
 *  Tailwind colour classes. */
const PAPER = "#FFFFFF";

/** The id the cards' grid points its `filter` at. One filter, one canvas, one
 *  height field — there is never a second instance of this wrapper. */
const FILTER_ID = "underwater";

/**
 * The canvas is one viewport now, not the whole wrapper, so this cap is
 * reached only by a very large screen at dpr 2. It still exists because a
 * 13%-alpha hairline survives a soft edge where a 60fps budget does not
 * survive 30 megapixels.
 */
const MAX_BUFFER_PX = 3_600_000;
/** No pointer for this long and the water is put away: the sim stops being
 *  stepped and uploaded, the grid keeps its ambient drift. */
const SIM_IDLE_MS = 6_000;

/** Context-loss recovery, same shape and same numbers as HeroRivers. */
const GL_REMOUNT_CAP = 3;
const GL_REMOUNT_DELAY_MS = 1500;
const GL_STABLE_RESET_MS = 10_000;

/** How far the wrapper's top still has to fall when the checker's flip TRACK
 *  ends. Derived from the two sections' own exported numbers, never retyped. */
const DEAD_TRAVEL_SVH = deadTravelSvh(CHECKER_TAIL_SVH, SECTION_OVERLAP_SVH);

/**
 * ⛔ THE FADE IS ANCHORED TO THE PICTURE, NOT TO THE TRACK, AND THAT IS THE
 * FIX FOR THE OWNER'S *"huge white gap"*. The second pass started the rise at
 * {@link DEAD_TRAVEL_SVH} — the end of the flip TRACK — and a capture at
 * 1440×900 then showed ~160px of a completely blank white viewport before the
 * grid read at all, because the checkerboard's last ink is gone ~112px of
 * wheel EARLIER than the track ends. See `underwater-grid-math.ts`.
 *
 * So both bounds are leads measured back from the same event the sections
 * agree on, and both come from the checker's own choreography:
 *   START  {@link STILL_AT}          — the field has gone flat and begins to thin
 *   FULL   {@link CHECKER_INK_GONE}  — that water has thinned to nothing
 * At 1440×900 that is 58.9svh → 30.1svh of lead, a 28.9svh rise, and the grid
 * is at ~95% at the moment the checker's last ink leaves the frame.
 */
const FADE_START_LEAD_SVH =
  DEAD_TRAVEL_SVH + checkerLeadSvh(STILL_AT, FLIP_SHARE, CHECKER_TAIL_SVH);
const FADE_FULL_LEAD_SVH =
  DEAD_TRAVEL_SVH + checkerLeadSvh(CHECKER_INK_GONE, FLIP_SHARE, CHECKER_TAIL_SVH);

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.warn("[underwater-grid] shader did not compile", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/** `--landing-blue` as 0..1 floats, with the token's own value as the fallback
 *  for the frame before the stylesheet is live. */
function readInk(host: HTMLElement): [number, number, number] {
  const raw = getComputedStyle(host).getPropertyValue("--landing-blue").trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(raw);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(raw);
  if (rgb) return [+rgb[1] / 255, +rgb[2] / 255, +rgb[3] / 255];
  return [0x00 / 255, 0x2f / 255, 0xa7 / 255];
}

export default function UnderwaterGrid({ children }: { children: ReactNode }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const causticRef = useRef<HTMLCanvasElement | null>(null);
  const feImageRef = useRef<SVGFEImageElement | null>(null);
  const feDispRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const reduced = useReducedMotion() ?? false;

  /** Motion accumulated since the last rendered frame, drained into the sim as
   *  ONE directed push — so a 240Hz mouse does not inject four times the
   *  water. Identical to the hero's `pending`. */
  const pending = useRef({ dx: 0, dy: 0, x: 0, y: 0, has: false });
  const lastPointer = useRef({ x: 0, y: 0, seen: false });
  const taps = useRef<{ x: number; y: number; amp: number }[]>([]);
  const lastTouchAt = useRef(0);

  const [glKey, setGlKey] = useState(0);
  const lossCount = useRef(0);
  const stableTimer = useRef<number | null>(null);

  const onLost = useCallback(() => {
    if (stableTimer.current !== null) {
      window.clearTimeout(stableTimer.current);
      stableTimer.current = null;
    }
    lossCount.current += 1;
    // Past the cap the sections are plain white, which is the same picture as
    // "no WebGL2" — never a loop of contexts born lost.
    if (lossCount.current > GL_REMOUNT_CAP) return;
    window.setTimeout(
      () => setGlKey((k) => k + 1),
      GL_REMOUNT_DELAY_MS * lossCount.current,
    );
  }, []);

  const track = useCallback(
    (x: number, y: number) => {
      if (reduced) return;
      lastTouchAt.current = performance.now();
      const prev = lastPointer.current;
      if (prev.seen) {
        const q = pending.current;
        q.dx += x - prev.x;
        q.dy += y - prev.y;
        q.x = x;
        q.y = y;
        q.has = true;
      }
      lastPointer.current = { x, y, seen: true };
    },
    [reduced],
  );

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const caustic = causticRef.current;
    if (!host || !canvas || !caustic) return;

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      // Unpremultiplied, and the pass never blends: one opaque write of
      // (ink, a) per fragment, composited over the wrapper's white by the
      // browser. Blending into a cleared transparent buffer and then handing
      // THAT to an unpremultiplied compositor is the classic way this kind of
      // overlay comes out washed out.
      premultipliedAlpha: false,
      powerPreference: "low-power",
    });
    if (!gl) return; // no WebGL2 → plain white, exactly as before.

    const onContextLost = (e: Event) => {
      e.preventDefault();
      console.warn("[underwater-grid] WebGL context lost — remounting");
      onLost();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);

    const vs = compile(gl, gl.VERTEX_SHADER, GRID_VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, buildGridFrag());
    const prog = vs && fs ? gl.createProgram() : null;
    if (!vs || !fs || !prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("[underwater-grid] link failed", gl.getProgramInfoLog(prog));
      return;
    }
    gl.useProgram(prog);
    gl.disable(gl.BLEND);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const U = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = U("uRes");
    const uScale = U("uScale");
    const uTime = U("uTime");
    const uSim = U("uSim");
    const uMotion = U("uMotion");
    const uInk = U("uInk");
    const ink = readInk(host);
    gl.uniform1i(U("uHeight"), 0);
    gl.uniform3fv(uInk, ink);
    gl.uniform1f(uMotion, reduced ? 0 : 1);
    const inkRgb: [number, number, number] = [
      Math.round(ink[0] * 255),
      Math.round(ink[1] * 255),
      Math.round(ink[2] * 255),
    ];

    // ── the height field, ONE VIEWPORT WIDE ──────────────────────
    let field: WaveField = createWaveField(4, 4);
    let sponge: Float32Array = new Float32Array(16);
    let half = new Uint16Array(16);
    const cellPx = HERO_CELL_PX;
    let cssW = 0;
    let cssH = 0;
    let scale = 1;
    /** Peak |height| in the field, refreshed by every upload. The refraction
     *  filter is switched off below `REFRACT_ENERGY_MIN` so a still page pays
     *  nothing for it — measured here because the upload already walks every
     *  cell, so it is free. */
    let energy = 0;
    const heightTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, heightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);

    // IEEE half from float — the hero's routine, 100k conversions a frame.
    const f32 = new Float32Array(1);
    const u32 = new Uint32Array(f32.buffer);
    const toHalf = (v: number): number => {
      f32[0] = v;
      const x = u32[0];
      const sign = (x >>> 16) & 0x8000;
      const exp = ((x >>> 23) & 0xff) - 127 + 15;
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

    // ── the caustic pass, drawn ABOVE the cards ──────────────────
    // Backing store is the SIM's own lattice, one texel per cell, stretched to
    // the viewport by CSS. The blur that costs is the browser's, and a blurry
    // caustic is the correct caustic.
    const cctx = caustic.getContext("2d", { alpha: true });
    let causticData: ImageData | null = null;

    // ── the refraction tile, handed to feDisplacementMap ─────────
    const tile = document.createElement("canvas");
    tile.width = REFRACT_TILE;
    tile.height = REFRACT_TILE;
    const tctx = tile.getContext("2d", { alpha: false });
    const tileData = tctx ? tctx.createImageData(REFRACT_TILE, REFRACT_TILE) : null;
    let refractTarget: HTMLElement | null = null;
    let lastRefractAt = 0;
    let lastScale = -1;
    let refracting = false;
    let causticDirty = false;
    // A flat 128/128 tile means "no displacement anywhere". Setting it once at
    // mount is what guarantees the filter can never be applied with an EMPTY
    // `feImage`, which resolves to transparent black — i.e. channel 0, i.e. a
    // constant -scale/2 px shove of the whole card grid.
    if (tctx && tileData) {
      tileData.data.fill(128);
      for (let i = 3; i < tileData.data.length; i += 4) tileData.data[i] = 255;
      tctx.putImageData(tileData, 0, 0);
      feImageRef.current?.setAttribute("href", tile.toDataURL("image/png"));
    }

    const resize = () => {
      cssW = Math.max(1, window.innerWidth);
      cssH = Math.max(1, window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      scale = Math.max(0.5, Math.min(dpr, Math.sqrt(MAX_BUFFER_PX / (cssW * cssH))));
      canvas.width = Math.round(cssW * scale);
      canvas.height = Math.round(cssH * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uRes, cssW, cssH);
      gl.uniform1f(uScale, scale);

      // ⚠️ THE HERO'S 6px CELL, ALWAYS. The first pass sized the field to the
      // whole wrapper (three to five viewports) and had to coarsen the lattice
      // past 320k cells; a viewport-sized field is ~36k at 1440x900, so the
      // ripples now run at the hero's own speed at every size.
      const cols = Math.max(8, Math.ceil(cssW / cellPx) + 2);
      const rows = Math.max(8, Math.ceil(cssH / cellPx) + 2);
      field = createWaveField(cols, rows);
      sponge = buildSponge(cols, rows);
      half = new Uint16Array(cols * rows);
      energy = 0;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, heightTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, cols, rows, 0, gl.RED, gl.HALF_FLOAT, null);
      gl.uniform3f(uSim, cellPx, cols, rows);

      caustic.width = cols;
      caustic.height = rows;
      causticData = cctx ? cctx.createImageData(cols, rows) : null;
      needsDraw = true;
    };

    const uploadHeight = () => {
      const { cols, rows, cur } = field;
      let peak = 0;
      for (let i = 0; i < cur.length; i++) {
        const v = cur[i];
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        half[i] = toHalf(v);
      }
      energy = peak;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, heightTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RED, gl.HALF_FLOAT, half);
    };

    /** A bow wave a little ahead of the finger and a trough just behind it —
     *  the wave equation turns that moving dipole into the V-wake by itself.
     *  Verbatim from the hero, including every constant. */
    const pushWater = () => {
      const q = pending.current;
      if (!q.has) return;
      q.has = false;
      const len = Math.hypot(q.dx, q.dy);
      if (len < 0.5) return;
      const amp = Math.min(len * HERO_FINGER_GAIN * 0.06, HERO_FINGER_CAP);
      const ux = q.dx / len;
      const uy = q.dy / len;
      const cx = q.x / cellPx + 1;
      const cy = q.y / cellPx + 1;
      addImpulse(field, cx + ux * 1.6, cy + uy * 1.6, amp, HERO_FINGER_RADIUS);
      addImpulse(field, cx - ux * 1.6, cy - uy * 1.6, -amp * 0.55, HERO_FINGER_RADIUS);
      q.dx = 0;
      q.dy = 0;
    };

    const dropTaps = () => {
      const list = taps.current;
      if (!list.length) return;
      for (const tp of list) {
        addImpulse(field, tp.x / cellPx + 1, tp.y / cellPx + 1, tp.amp, HERO_FINGER_RADIUS * 1.25);
      }
      list.length = 0;
    };

    /** The height field, sampled at (viewport css px) with bounds clamped. */
    const heightAt = (x: number, y: number): number => {
      const { cols, rows, cur } = field;
      const cx = Math.min(cols - 1, Math.max(0, Math.round(x / cellPx) + 1));
      const cy = Math.min(rows - 1, Math.max(0, Math.round(y / cellPx) + 1));
      return cur[cy * cols + cx];
    };

    /**
     * ═══ THE CARDS ARE UNDER THE WATER ══════════════════════════════════
     * Owner: *"the cards look like they're above the water when they should be
     * below the water, me moving the cursor over them should distort how they
     * look"*.
     *
     * `feImage` takes a URL and nothing else — it cannot point at a canvas
     * object — so the field's gradient is painted into a small tile, encoded
     * as an offset from 128 in R (x) and G (y), and handed over as a data URL
     * at {@link REFRACT_FPS}.
     *
     * The tile describes ONE VIEWPORT, because one viewport is all the height
     * field ever covers — see {@link REFRACT_NEUTRAL} for the mobile capture
     * that forced that. Its `feImage` subregion is placed in the element's own
     * user space (origin = the element's border box), so the four numbers
     * written here are the viewport's position INSIDE the card grid.
     */
    const paintRefraction = (target: HTMLElement) => {
      if (!tctx || !tileData) return;
      const r = target.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const d = tileData.data;
      for (let j = 0; j < REFRACT_TILE; j++) {
        const py = ((j + 0.5) / REFRACT_TILE) * cssH;
        for (let i = 0; i < REFRACT_TILE; i++) {
          const px = ((i + 0.5) / REFRACT_TILE) * cssW;
          const gx = (heightAt(px + cellPx, py) - heightAt(px - cellPx, py)) * 0.5;
          const gy = (heightAt(px, py + cellPx) - heightAt(px, py - cellPx)) * 0.5;
          const o = (j * REFRACT_TILE + i) * 4;
          d[o] = 128 + Math.max(-127, Math.min(127, gx * REFRACT_ENCODE));
          d[o + 1] = 128 + Math.max(-127, Math.min(127, gy * REFRACT_ENCODE));
          d[o + 2] = 128;
          d[o + 3] = 255;
        }
      }
      tctx.putImageData(tileData, 0, 0);
      const fe = feImageRef.current;
      if (!fe) return;
      fe.setAttribute("x", String(-r.left));
      fe.setAttribute("y", String(-r.top));
      fe.setAttribute("width", String(cssW));
      fe.setAttribute("height", String(cssH));
      fe.setAttribute("href", tile.toDataURL("image/png"));

      // ⛔ THE SCALE IS A FRACTION OF THE CARD, NOT A FIXED 14px. `scale` is an
      // absolute length in the filtered element's user space, so one number
      // for every width made the phone four times stronger than the desktop —
      // measured at 34.15% of pixels moved vs 7.96%, with the card's own body
      // copy sheared past reading at 375. See `refractScalePx`.
      const scale = refractScalePx(r.width);
      if (scale !== lastScale) {
        lastScale = scale;
        feDispRef.current?.setAttribute("scale", String(scale));
      }
    };

    /**
     * The caustic. On a white ground light cannot be ADDED (DESIGN.md, "the
     * still deep"), so what moves over the glass is ink gained in the troughs
     * and along the steep flanks — a ripple shadow, at a few percent.
     */
    const paintCaustic = () => {
      if (!cctx || !causticData) return;
      const { cols, rows, cur } = field;
      const d = causticData.data;
      for (let y = 0; y < rows; y++) {
        const up = y > 0 ? -cols : 0;
        const dn = y < rows - 1 ? cols : 0;
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const hx = cur[i + (x < cols - 1 ? 1 : 0)] - cur[i - (x > 0 ? 1 : 0)];
          const hy = cur[i + dn] - cur[i + up];
          const trough = cur[i] < 0 ? -cur[i] * 2 : 0;
          const slope = (Math.abs(hx) + Math.abs(hy)) * 2.5;
          const a = Math.min(
            CAUSTIC_MAX_ALPHA,
            trough * CAUSTIC_TROUGH_ALPHA + slope * CAUSTIC_SLOPE_ALPHA,
          );
          const o = i * 4;
          d[o] = inkRgb[0];
          d[o + 1] = inkRgb[1];
          d[o + 2] = inkRgb[2];
          d[o + 3] = (a * 255) | 0;
        }
      }
      cctx.putImageData(causticData, 0, 0);
    };

    const setRefracting = (on: boolean) => {
      if (on === refracting) return;
      refracting = on;
      if (on) host.setAttribute("data-refract", "");
      else host.removeAttribute("data-refract");
    };

    let raf = 0;
    let inPlay = false;
    let cleared = true;
    let lastOpacity = -1;
    let needsDraw = true;
    resize();

    const setOpacity = (v: number) => {
      if (Math.abs(v - lastOpacity) < 0.002) return;
      lastOpacity = v;
      const s = String(v);
      canvas.style.opacity = s;
      caustic.style.opacity = s;
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      // Nowhere near the viewport: keep the rAF alive but do no GPU or CPU
      // work. This wrapper is a third of the page's height; it must cost
      // nothing while the reader is up in the hero.
      if (!inPlay) return;

      // ⚠️ ONE LAYOUT READ PER FRAME, AND IT IS THE WHOLE HAND-OFF. The
      // opacity is a pure function of this rect — no time, no easing, no
      // state — so the transition is reversible to the pixel, which is the
      // landing page's standing rule.
      const rect = host.getBoundingClientRect();
      const vh = window.innerHeight;
      const op = gridOpacity(
        rect.top,
        rect.bottom,
        vh,
        FADE_START_LEAD_SVH,
        FADE_FULL_LEAD_SVH,
      );
      setOpacity(op);
      if (op <= 0) {
        setRefracting(false);
        return;
      }
      gl.uniform1f(uTime, reduced ? 0 : now / 1000);

      if (!reduced) {
        // The water is only simulated while someone is in it. Otherwise the
        // grid keeps only its ambient drift, for a fraction of the cost.
        const wet = now - lastTouchAt.current < SIM_IDLE_MS || taps.current.length > 0;
        if (wet) {
          dropTaps();
          pushWater();
          for (let i = 0; i < HERO_SUBSTEPS; i++) stepWaveField(field, sponge);
          uploadHeight();
          cleared = false;
        } else if (!cleared) {
          // One last upload of a zeroed field, so the last wake does not
          // freeze into the texture mid-ripple.
          field.cur.fill(0);
          field.prev.fill(0);
          uploadHeight();
          cleared = true;
        }

        // The filter and the caustic are the expensive half, so they run only
        // while there is real water in the field, and only at REFRACT_FPS.
        // ⚠️ THE TILE IS PAINTED BEFORE THE ATTRIBUTE IS SET, never after: the
        // attribute is what applies the filter, and a filter applied one frame
        // ahead of its map is one frame of the wrong warp.
        const alive = energy > REFRACT_ENERGY_MIN;
        if (alive) {
          if (now - lastRefractAt >= 1000 / REFRACT_FPS) {
            lastRefractAt = now;
            if (!refractTarget || !refractTarget.isConnected) {
              refractTarget = host.querySelector<HTMLElement>("[data-underwater-refract]");
            }
            if (refractTarget) paintRefraction(refractTarget);
            paintCaustic();
            causticDirty = true;
          }
          setRefracting(true);
        } else {
          setRefracting(false);
          if (causticDirty) {
            cctx?.clearRect(0, 0, caustic.width, caustic.height);
            causticDirty = false;
          }
        }
      }

      // Reduced motion is a still picture: no drift, no water, and the grid is
      // viewport-anchored, so nothing but a resize can change the frame. Draw
      // it once and then leave the GPU alone.
      if (reduced) {
        if (!needsDraw) return;
        needsDraw = false;
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const onResize = () => resize();
    window.addEventListener("resize", onResize);

    // ⚠️ THE ROOT IS EXTENDED DOWNWARD BY THE FADE'S OWN HEAD START. The rise
    // begins while the wrapper is still `FADE_START_LEAD_SVH` (≈59svh) below
    // the fold, so a plain threshold-0 observer — or the 100% this used while
    // the head start was only 17.7svh — would arm the loop after the grid was
    // already due on screen, which is the blank-viewport frame all over again.
    // Rounded up to whole viewports so the margin can never be short.
    const armVh = Math.max(1, Math.ceil(FADE_START_LEAD_SVH / 100));
    const io = new IntersectionObserver(
      ([e]) => {
        inPlay = e.isIntersecting;
      },
      { threshold: 0, rootMargin: `0px 0px ${armVh * 100}% 0px` },
    );
    io.observe(host);

    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      io.disconnect();
      host.removeAttribute("data-refract");
      canvas.removeEventListener("webglcontextlost", onContextLost);
      gl.deleteTexture(heightTex);
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [glKey, reduced, onLost]);

  // A canvas that has been alive this long has earned the loss count back —
  // a run of hot reloads must not switch the water off for the rest of a visit
  // (the exact regression HeroRivers documents).
  useEffect(() => {
    stableTimer.current = window.setTimeout(() => {
      lossCount.current = 0;
      stableTimer.current = null;
    }, GL_STABLE_RESET_MS);
    return () => {
      if (stableTimer.current !== null) window.clearTimeout(stableTimer.current);
    };
  }, [glKey]);

  return (
    <div
      ref={hostRef}
      data-underwater-grid=""
      className="relative w-full"
      style={{ background: PAPER }}
      onPointerMove={(e) => {
        // Client coords, unadjusted: the field is one viewport, in viewport
        // space, because the canvas is fixed to the viewport.
        track(e.clientX, e.clientY);
      }}
      onPointerDown={(e) => {
        if (reduced) return;
        lastTouchAt.current = performance.now();
        taps.current.push({
          x: e.clientX,
          y: e.clientY,
          amp: HERO_TAP_MIN + Math.random() * (HERO_TAP_MAX - HERO_TAP_MIN),
        });
      }}
      onPointerLeave={() => {
        lastPointer.current.seen = false;
        pending.current.has = false;
        pending.current.dx = 0;
        pending.current.dy = 0;
      }}
    >
      {/* THE ONE RULE THAT MAKES THE CANVAS VISIBLE. Both children paint an
          opaque white of their own; the ground moved up here, so they hand it
          back. Scoped to this wrapper's own direct children, `!important`
          because both whites are inline styles.

          THE SECOND RULE IS THE REFRACTION, and it is a rule rather than an
          inline style for one reason: it must be able to come OFF. The filter
          is applied only while `data-refract` is on the wrapper — i.e. only
          while there is water in the field — so a page nobody has touched
          renders the cards with no filter at all, which is what
          "a static page costs nothing" means.

          ⚠️ THE THIRD RULE IS A MEASURED FIX, NOT A PRECAUTION. A `filter`
          makes its element a BACKDROP ROOT, so the cards' own
          `backdrop-filter: blur(28px) saturate(140%)` stops sampling the grid
          behind them and starts sampling the (empty) filtered group. Captured
          at 1440x900 mid-drag, that laid a bright fog over every plate and
          visibly washed out the body copy — the owner asked for the cards to
          be distorted, not dimmed. Turning the backdrop blur off for exactly
          as long as the filter is on costs nothing visually (what it was
          blurring is a 13%-alpha hairline) and the plate keeps all four
          layers that actually carry the glass: fill, border, inner highlight
          and shadow. Verified by capture with and without. */}
      <style>{`[data-underwater-grid] > section { background: transparent !important; }
[data-underwater-grid][data-refract] [data-underwater-refract] { filter: url(#${FILTER_ID}); }
[data-underwater-grid][data-refract] [data-underwater-refract] .fc-glass { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }`}</style>

      {/* ⚠️ FIXED, NOT ABSOLUTE, AND THAT IS DELIVERABLE ONE. See the note at
          the top of this file: an absolutely-placed canvas has a top edge and
          the owner watched it cross a blank white viewport twice. Fixed, it
          covers the frame the checkerboard froze and simply fades up on it.
          `opacity` starts at 0 so nothing is painted over the flip. */}
      <canvas
        key={glKey}
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full"
        style={{ opacity: 0 }}
      />

      {/* The displacement map's source. Zero-sized and aria-hidden: it exists
          only to be pointed at by `filter: url(#underwater)`. */}
      <svg
        aria-hidden="true"
        focusable="false"
        width="0"
        height="0"
        className="pointer-events-none absolute"
        style={{ width: 0, height: 0 }}
      >
        <filter
          id={FILTER_ID}
          colorInterpolationFilters="sRGB"
          /* The tile's rect is written in the FILTERED ELEMENT's own px, so it
             can track the viewport inside a card grid of any height. */
          primitiveUnits="userSpaceOnUse"
        >
          {/* "Displace by nothing", everywhere the tile does not reach — i.e.
              every part of the card grid that is off screen. Without it those
              parts would read the empty (transparent black) map and be shoved
              a constant -scale/2 px. */}
          <feFlood floodColor={REFRACT_NEUTRAL} result="flat" />
          <feImage ref={feImageRef} preserveAspectRatio="none" result="tile" />
          <feMerge result="water">
            <feMergeNode in="flat" />
            <feMergeNode in="tile" />
          </feMerge>
          <feDisplacementMap
            ref={feDispRef}
            in="SourceGraphic"
            in2="water"
            /* Overwritten every refresh by `refractScalePx(cardGridWidth)`.
               The ceiling is the value here so a filter applied before the
               first tile is painted can never be STRONGER than intended. */
            scale={REFRACT_SCALE_PX}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </svg>

      {children}

      {/* THE CAUSTIC, ABOVE THE CARDS. Last child, so it paints over
          everything in the wrapper; `pointer-events-none` so it is not there
          as far as the reader is concerned. Its backing store is the sim's own
          lattice and the browser does the blur. */}
      <canvas
        ref={causticRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full"
        style={{ opacity: 0 }}
      />
    </div>
  );
}
