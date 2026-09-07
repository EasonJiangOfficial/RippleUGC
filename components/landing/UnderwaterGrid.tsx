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
 * and the CARDS as well, each one moved as a whole piece. See "the cards
 * are under the water" below.
 *
 * ═══ THE THIRD PASS: THE SAME PICTURE, THREE TIMES CHEAPER ════════════════
 * Owner, 2026-09-04: *"why is the water drag effect on this section so
 * laggy"*. Every ruling above was kept and the two things carrying the cost
 * were taken out:
 *
 *   1. THE CARDS' `feDisplacementMap` IS GONE. A filtered subtree cannot stay
 *      a cheap composited layer, so Chrome re-produced the filter over the
 *      whole 1240×1614 css px card grid, 8M device px at dpr 2, on
 *      essentially every frame. The distortion is now a per-card
 *      `translate3d` + `rotate` + `scale`, sampled from the same height field
 *      every rAF: compositor work, and measured as free.
 *   2. THE CAUSTIC'S OWN CANVAS IS GONE. It was a second `position: fixed`
 *      full-viewport layer; the identical arithmetic now runs in the grid's
 *      fragment shader, which was already sampling that field.
 *
 * Measured at 1440×900, dpr 2, on a 3s drag across the cards, median of three
 * runs: p50 frame interval 292ms before, and the hero's own water 125ms in
 * the same harness. The numbers after are in the commit body.
 *
 * Without WebGL2 this draws nothing at all, moves no card, and the sections
 * are plain white, which is what they were before this existed.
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
  CARD_EASE,
  CARD_SETTLE_PX,
  GRID_VERT,
  HERO_CELL_PX,
  HERO_FINGER_CAP,
  HERO_FINGER_GAIN,
  HERO_FINGER_RADIUS,
  HERO_SUBSTEPS,
  HERO_TAP_MAX,
  HERO_TAP_MIN,
  WATER_ENERGY_MIN,
  buildGridFrag,
  buildSponge,
  cardWaterTransform,
  checkerLeadSvh,
  CHECKER_INK_GONE,
  deadTravelSvh,
  gridOpacity,
} from "./underwater-grid-math";
import { CHECKER_TAIL_SVH, SECTION_OVERLAP_SVH } from "./FeatureCards";
import { FLIP_SHARE, STILL_AT } from "./checker-flip-grid";
import { useNearViewport } from "./warm-ahead";

/** The ground the checkerboard hands over, and the ground both sections used
 *  to paint themselves. A constant, not `bg-white`: the palette guard bans raw
 *  Tailwind colour classes. */
const PAPER = "#FFFFFF";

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

/**
 * ⚠️ THE HEAD START, IN WHOLE VIEWPORTS, AND IT ARMS TWO THINGS NOW. The rise
 * begins while the wrapper is still {@link FADE_START_LEAD_SVH} (≈59svh at
 * 1440x900) below the fold, so anything armed by a plain threshold-0 observer
 * arrives after the grid is already due on screen — the blank-viewport frame
 * the second pass was written to kill. Rounded UP to whole viewports so the
 * margin can never be short.
 *
 * It gates the rAF loop (`inPlay`, below) and — since the third pass — the
 * WHOLE GL BUILD: the context, the shaders, the height texture and the loop
 * itself. Stage 1's rule, verbatim: warm ahead, never late.
 */
const ARM_VIEWPORTS = Math.max(1, Math.ceil(FADE_START_LEAD_SVH / 100));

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
  const reduced = useReducedMotion() ?? false;

  /**
   * ⛔ NOTHING GL HAPPENS UNTIL THE GRID IS NEARLY DUE, AND THAT IS THE WHOLE
   * OF THIS FILE'S SHARE OF "STREAM AND WARM AHEAD".
   *
   * This wrapper opens several viewports below the hero, and the effect below
   * used to run on mount: `getContext("webgl2")`, two shader compiles, a link,
   * a VAO, a buffer, a half-float height texture and a rAF loop — all of it
   * racing the hero's own WebGL and the first paint, for a section nobody can
   * see yet. Measured on the dev server at 1440x900 (swiftshader, three runs,
   * page never scrolled): the grid's context was created 413 / 422 / 430 ms
   * into the load.
   *
   * `useNearViewport` moves every one of those to the moment the grid comes
   * within {@link ARM_VIEWPORTS} screens — the SAME head start the fade uses,
   * so the build is finished before the first frame the grid is due on. A
   * browser without `IntersectionObserver` gets `true` at once, i.e. exactly
   * the old eager behaviour: this decides WHEN, never WHETHER.
   */
  const near = useNearViewport(hostRef, ARM_VIEWPORTS);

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
    // See `near` above: no context, no compile, no texture and no loop until
    // the grid is within its arming margin.
    if (!host || !canvas || !near) return;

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

    // ⚠️ A CONTEXT CAN COME BACK ALREADY LOST, AND THE OLD CLEANUP GUARANTEED
    // IT. The teardown called `loseContext()` unconditionally, so React
    // StrictMode's double effect, and every hot reload, handed the second
    // run a context that was dead before its first draw, and the section went
    // white with no error anywhere. Same guard, same shape, as
    // `HallOfFameField.tsx`: ask for it back, wait once, remount.
    if (gl.isContextLost()) {
      console.warn("[underwater-grid] context arrived lost, asking for a restore");
      const ext = gl.getExtension("WEBGL_lose_context");
      const onRestored = () => setGlKey((k) => k + 1);
      canvas.addEventListener("webglcontextrestored", onRestored, { once: true });
      ext?.restoreContext();
      return () => canvas.removeEventListener("webglcontextrestored", onRestored);
    }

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

    // ── the cards, moved as whole pieces ────────────────────────
    // ⛔ THIS REPLACED AN SVG `feDisplacementMap` ON THE CARD GRID, AND THAT
    // REPLACEMENT IS THE FIX FOR *"why is the water drag effect on this
    // section so laggy"*. The filter forced Chrome to re-produce the entire
    // card grid every frame; a transform on each card is compositor work the
    // GPU does anyway. The look is not the same look: a whole card moves
    // instead of its pixels shearing, but it is the look the ruling asked
    // for: the cards are under the water and the water moves them.
    //
    // ⚠️ THE TARGET IS THE PLATE, NOT THE `<li>`. Framer Motion owns the
    // cell's `transform` for the whole wave entrance (opacity/y/scale off
    // `scrollYProgress`), so writing there would be two authors on one
    // property. The plate inside it has no other transform at all.
    type Card = { el: HTMLElement; x: number; y: number; rot: number; sc: number; on: boolean };
    let cards: Card[] = [];
    let cardsAt = -1e9;
    /** Scratch for the READ pass. Every rect is read before any transform is
     *  written: interleaving them is six forced layouts a frame instead of
     *  one, which would hand back the cost this whole change removes. */
    let boxes: DOMRect[] = [];

    /**
     * ⚠️ THE GLASS COMES OFF WHILE THE WATER MOVES, AND THAT IS NOW A
     * MEASURED TRADE RATHER THAN A SIDE EFFECT.
     *
     * It used to come off because the `filter` on the card grid made that
     * grid a BACKDROP ROOT and the plates went to fog. The filter is gone, so
     * the rule could simply have gone with it, and it was taken out and
     * measured: in one page session at 1440x900 dpr 2, alternating six times
     * over the same drag, p50 frame interval was 158.3ms with the plates'
     * `backdrop-filter: blur(28px) saturate(140%)` live against 125.1ms with
     * it off. Six blurs whose backdrop is a canvas repainting every frame is
     * 21% of the budget to blur a 13%-alpha hairline.
     *
     * So the glass stays for the still page, which is the picture the owner
     * signed off, *"make the feature cards more translucent glass"*, and
     * steps aside for the seconds the pointer is actually in the water.
     */
    let wet = false;
    const setWet = (on: boolean) => {
      if (on === wet) return;
      wet = on;
      if (on) host.setAttribute("data-wet", "");
      else host.removeAttribute("data-wet");
    };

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
     * Owner: *"the cards look like they're above the water when they should
     * be below the water, me moving the cursor over them should distort how
     * they look"*.
     *
     * One read pass, then one write pass. Each card samples the field where
     * the pointer is (clamped into its own box) and takes the shove, the tilt
     * and the lens from the gradient and height there: the same central
     * differences the shader takes, so the card and the ruling under it
     * agree.
     *
     * `alive` false eases every card back to identity and then REMOVES the
     * transform, so a page nobody has touched carries no promoted layer.
     */
    const moveCards = (alive: boolean, now: number) => {
      setWet(alive);
      if (cardsAt + 1000 < now && (!cards.length || !cards[0].el.isConnected)) {
        cardsAt = now;
        cards = Array.from(
          host.querySelectorAll<HTMLElement>("[data-underwater-card]"),
        ).map((el) => ({ el, x: 0, y: 0, rot: 0, sc: 1, on: false }));
        boxes = new Array(cards.length);
      }
      if (!cards.length) return;

      // READ.
      if (alive) for (let i = 0; i < cards.length; i++) boxes[i] = cards[i].el.getBoundingClientRect();

      // WRITE.
      for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        let tx = 0;
        let ty = 0;
        let trot = 0;
        let tsc = 1;
        const r = alive ? boxes[i] : null;
        // ⛔ THE SAMPLE IS TAKEN AT THE POINTER, NOT AT THE CARD'S CENTRE, AND
        // THE CENTRE SHIPPED FOR ONE CAPTURE. A wake is local: the finger's
        // impulse radius is 3.2 cells, about 19px, so a 400x500 card asked
        // about its own middle reads water that is 200px away from where the
        // cursor made any. Captured: `matrix(0.9993, …, 0.13, 0.17)`, a
        // thirteen-hundredths-of-a-pixel shove, which is no distortion at all.
        //
        // The pointer clamped INTO the card's box is the right point: for the
        // card under the cursor it is the cursor, and for its neighbours it
        // is their nearest edge, where the same wake is weaker. The falloff
        // is the water's own, not a curve invented here.
        const pt = lastPointer.current;
        if (r && pt.seen && r.width > 0 && r.bottom > -160 && r.top < cssH + 160) {
          const clamp = (v: number, lo: number, hi: number) =>
            v < lo ? lo : v > hi ? hi : v;
          const sx = clamp(pt.x, r.left + 8, r.right - 8);
          const sy = clamp(pt.y, r.top + 8, r.bottom - 8);
          const t = cardWaterTransform(
            (heightAt(sx + cellPx, sy) - heightAt(sx - cellPx, sy)) * 0.5,
            (heightAt(sx, sy + cellPx) - heightAt(sx, sy - cellPx)) * 0.5,
            heightAt(sx, sy),
          );
          tx = t.x;
          ty = t.y;
          trot = t.rot;
          tsc = t.scale;
        }
        c.x += (tx - c.x) * CARD_EASE;
        c.y += (ty - c.y) * CARD_EASE;
        c.rot += (trot - c.rot) * CARD_EASE;
        c.sc += (tsc - c.sc) * CARD_EASE;
        const still =
          Math.abs(c.x) < CARD_SETTLE_PX &&
          Math.abs(c.y) < CARD_SETTLE_PX &&
          Math.abs(c.rot) < CARD_SETTLE_PX &&
          Math.abs(c.sc - 1) < CARD_SETTLE_PX / 100;
        if (still) {
          if (c.on) {
            c.el.style.transform = "";
            c.on = false;
          }
          c.x = 0;
          c.y = 0;
          c.rot = 0;
          c.sc = 1;
          continue;
        }
        c.el.style.transform = `translate3d(${c.x.toFixed(2)}px, ${c.y.toFixed(
          2,
        )}px, 0) rotate(${c.rot.toFixed(3)}deg) scale(${c.sc.toFixed(4)})`;
        c.on = true;
      }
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
      canvas.style.opacity = String(v);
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
        if (!reduced) moveCards(false, now);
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

        // ⛔ NO RATE GATE HERE, AND ITS ABSENCE IS DELIBERATE. The old filter
        // path was throttled to 15fps and the throttle was INERT: the section
        // was rendering slower than the 66.7ms it gated, so it never once
        // skipped a refresh. A transform costs the compositor a matrix, so
        // the cards ride every frame and read as being IN the water rather
        // than catching up with it.
        moveCards(energy > WATER_ENERGY_MIN, now);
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

    // ⚠️ THE ROOT IS EXTENDED DOWNWARD BY THE FADE'S OWN HEAD START — the same
    // {@link ARM_VIEWPORTS} that gates the build above, so the loop can never
    // arm later than the context it draws with. See that constant's note.
    const io = new IntersectionObserver(
      ([e]) => {
        inPlay = e.isIntersecting;
      },
      { threshold: 0, rootMargin: `0px 0px ${ARM_VIEWPORTS * 100}% 0px` },
    );
    io.observe(host);

    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      io.disconnect();
      host.removeAttribute("data-wet");
      for (const c of cards) c.el.style.transform = "";
      canvas.removeEventListener("webglcontextlost", onContextLost);
      // ⛔ THE GPU OBJECTS GO, THE CONTEXT STAYS. This used to end with an
      // unconditional `loseContext()`, which is the exact regression
      // `HallOfFameField.tsx` documents: StrictMode's second effect run, a
      // hot reload and a restored context all reuse this same canvas, and a
      // deliberately killed context is a section that renders nothing with
      // no error to find.
      if (!gl.isContextLost()) {
        gl.deleteTexture(heightTex);
        gl.deleteBuffer(buf);
        gl.deleteVertexArray(vao);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      }
    };
  }, [glKey, reduced, onLost, near]);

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

          ⛔ THE `filter: url(#underwater)` RULE THAT USED TO SIT HERE IS
          GONE. It is what the owner was feeling, *"why is the water drag
          effect on this section so laggy"*, and the cards are distorted by a
          per-card transform now instead.

          ⚠️ THE SECOND RULE STAYED, FOR A NEW AND MEASURED REASON. It used to
          exist because a `filter` makes its element a backdrop root and the
          plates went to fog. With the filter gone it was removed and then
          measured back in: alternating six times over the same drag in one
          session at 1440x900 dpr 2, p50 frame interval was 158.3ms with the
          plates' blur live and 125.1ms with it off: 21% of the budget to
          blur a 13%-alpha hairline, because six backdrop blurs whose backdrop
          is a canvas repainting every frame cannot be cached. The glass is
          the picture at rest and steps aside while the pointer is in the
          water. */}
      <style>{`[data-underwater-grid] > section { background: transparent !important; }
[data-underwater-grid][data-wet] [data-underwater-card] { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }`}</style>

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

      {children}
    </div>
  );
}
