"use client";

/**
 * THE HALL OF FAME FIELD — 17,000 fish that keep becoming a different creator.
 *
 * Owner, 2026-09-03: *"a particle field that arranges all the particles to
 * match the images, the 18 images, and then it rearranges itself in random
 * orders ... the particles should match the shape of the images. I don't want
 * it to really use the images."*
 * Owner, 2026-09-04: *"for the pixel field there needs to be more pixels"*;
 * *"can you add a fish tail to each pixel ... each pixel is like a fish"*;
 * *"the pixels reforming isn't smooth enough, it's almost as if the image
 * resets before they move"*.
 *
 * The photos never load: `scripts/build-hall-of-fame-points.mts` sampled each
 * card into exactly 17,000 points (x, y, ink) once, and that 1.5 MB file is all
 * the browser sees.
 *
 * How it moves. The CPU owns every particle's CURRENT position (`cur`), and
 * that is the only thing the GPU is ever told to draw. A morph does not start
 * from the last card's point set; it starts from wherever each particle IS —
 * `from = cur − repel`, so the first morph frame differs from the last held
 * frame by one frame of smoothstep, not by a jump. Each particle eases with a
 * per-particle stagger and a sideways bulge (flight, not a crossfade), the
 * pointer pushes particles aside with a displacement that relaxes instead of
 * snapping, and the particle's velocity gives it a heading.
 *
 * How it draws. One instanced draw call: a unit quad per particle, rotated to
 * its heading; the fragment shader carves the quad into a fish — a 2 px head
 * disk with a tapering tail streak behind it that wags (sinusoidal, per-fish
 * phase) while travelling and barely at all while held. Klein-blue ink on
 * white; the point's ink is its alpha, which is how tone — a cheek, a hood —
 * reads.
 *
 * Robustness (the owner's Chrome once showed an empty field): it draws the
 * moment the points arrive, without waiting for an IntersectionObserver or a
 * reduced-motion hook to settle; every failure to draw is a `console.warn`
 * with the reason; a lost context rebuilds on restore; `?hofDebug=1` overlays
 * count, card, fps and the last error, and exposes `window.__hofDebug` for
 * measurement (positions, a manual frame clock, the morph-start displacement).
 *
 * Reduced motion holds one card, fish still, no wag. Without WebGL2 nothing is
 * painted here at all — the copy stands alone.
 */

import { useEffect, useRef, useState } from "react";

import { cardOrder, morphEase } from "./hall-of-fame-order";

const POINTS_URL = "/landing/hall-of-fame/points.bin";
const MANIFEST_URL = "/landing/hall-of-fame/manifest.json";
const HOLD_MS = 3500;
const MORPH_MS = 1700;
/** Share of the morph window over which points start (the stagger). */
const SPREAD = 0.45;
/** Sideways bulge of a particle's flight, as a share of its travel. */
const BULGE = 0.18;
/** Pointer repel: radius and push, in isotropic card units (card height = 1). */
const REPEL_R = 0.16;
const REPEL_K = 0.55;
/** How fast the repel displacement relaxes (ms to ~63 %). */
const REPEL_TAU = 120;
/** Fish: head radius in CSS px; tail length in CSS px follows the card width. */
const HEAD_R = 1.0;
const TAIL_MIN = 6;
const TAIL_MAX = 9;
/** International Klein Blue, `--landing-blue`, as 0..1 RGB. */
const INK: [number, number, number] = [0 / 255, 47 / 255, 167 / 255];
/** Per-instance record: x, y (card 0..1), heading (rad, screen space), speed (CSS px/frame), ink. */
const STRIDE = 5;

const VERT = /* glsl */ `#version 300 es
precision highp float;
in vec2 aCorner;   // unit quad, -1..1
in vec4 aState;    // x, y (card space), heading (rad, y down), speed (CSS px/frame)
in float aInk;
in float aPhase;
uniform vec2 uFit;    // card-space → NDC scale
uniform vec2 uPx;     // device px → NDC
uniform float uLen;   // fish length, device px
uniform float uHalfH; // quad half height, device px
out vec2 vLocal;      // device px; x along the fish (tail −, nose +), y across
out float vInk;
out float vPhase;
out float vSpeed;
void main() {
  vec2 p = aState.xy;
  vec2 c = vec2((p.x - 0.5) * 2.0 * uFit.x, (0.5 - p.y) * 2.0 * uFit.y);
  vec2 local = vec2(aCorner.x * uLen * 0.5, aCorner.y * uHalfH);
  float h = aState.z;
  float cs = cos(h);
  float sn = sin(h);
  // Rotate in screen space (y down), then flip y into NDC.
  vec2 rot = vec2(local.x * cs - local.y * sn, local.x * sn + local.y * cs);
  gl_Position = vec4(c + vec2(rot.x * uPx.x, -rot.y * uPx.y), 0.0, 1.0);
  vLocal = local;
  vInk = aInk;
  vPhase = aPhase;
  vSpeed = aState.w;
}`;

const FRAG = /* glsl */ `#version 300 es
// highp to match the vertex stage: uLen is shared, and a program whose
// stages disagree on a uniform's precision does not link.
precision highp float;
in vec2 vLocal;
in float vInk;
in float vPhase;
in float vSpeed;
uniform vec3 uColor;
uniform float uLen;   // device px
uniform float uHead;  // head radius, device px
uniform float uDpr;
uniform float uTime;  // seconds
uniform float uWag;   // 0 under reduced motion
out vec4 outColor;
void main() {
  float halfLen = uLen * 0.5;
  float u = (vLocal.x + halfLen) / uLen;      // 0 at the tail tip, 1 at the nose
  float sc = halfLen - uHead;                 // head centre along the fish
  // The tail swings, the nose does not: big and quick while travelling, a
  // breath while held.
  float travel = clamp(vSpeed / 1.5, 0.0, 1.0);
  float amp = uWag * uDpr * mix(0.22, 1.1, travel);
  float freq = mix(5.0, 14.0, travel);
  float wag = amp * sin(uTime * freq + vPhase) * pow(1.0 - u, 1.6);
  float y = abs(vLocal.y - wag);
  // Half-width: a disk at the head, a taper behind it.
  float d = vLocal.x - sc;
  float headHw = sqrt(max(0.0, uHead * uHead - d * d));
  float tt = clamp((vLocal.x + halfLen) / max(0.001, sc + halfLen), 0.0, 1.0);
  float tailHw = uHead * 0.7 * pow(tt, 0.8);
  float hw = vLocal.x > sc ? headHw : tailHw;
  float a = 1.0 - smoothstep(hw - 0.75, hw + 0.75, y);
  float tailFade = mix(0.12, 1.0, smoothstep(0.0, 0.9, u));
  float alpha = a * tailFade * (0.30 + 0.70 * vInk);
  outColor = vec4(uColor * alpha, alpha);
}`;

function warn(reason: string, detail?: unknown) {
  if (detail === undefined) console.warn(`[hall-of-fame] ${reason}`);
  else console.warn(`[hall-of-fame] ${reason}`, detail);
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`shader did not compile: ${log ?? "(no log)"}`);
  }
  return sh;
}

type Points = { images: number; points: number; aspect: number; data: DataView };

/** The manifest is small and revalidated; the big file is cached hard, keyed by the manifest's count. */
async function loadPoints(): Promise<Points> {
  const m = await fetch(MANIFEST_URL, { cache: "no-cache" });
  if (!m.ok) throw new Error(`manifest fetch failed: HTTP ${m.status}`);
  const manifest = (await m.json()) as { images: number; points: number; aspect: number };
  const b = await fetch(`${POINTS_URL}?v=${manifest.images}x${manifest.points}`, { cache: "force-cache" });
  if (!b.ok) throw new Error(`points.bin fetch failed: HTTP ${b.status}`);
  const buf = await b.arrayBuffer();
  const want = manifest.images * manifest.points * 5;
  if (buf.byteLength !== want) throw new Error(`points.bin is ${buf.byteLength} bytes, manifest says ${want}`);
  return { ...manifest, data: new DataView(buf) };
}

/** Card `k` into preallocated arrays: positions (x, y in 0..1) and ink (0..1). */
function fillCard(p: Points, k: number, pos: Float32Array, ink: Float32Array) {
  for (let i = 0; i < p.points; i++) {
    const o = (k * p.points + i) * 5;
    pos[i * 2] = p.data.getUint16(o, true) / 65535;
    pos[i * 2 + 1] = p.data.getUint16(o + 2, true) / 65535;
    ink[i] = p.data.getUint8(o + 4) / 255;
  }
}

export type HallOfFameDebug = {
  count: number;
  card: number;
  phase: "hold" | "morph";
  t: number;
  fps: number;
  frame: number;
  lastError: string | null;
  dpr: number;
  fishLenPx: number;
  /** The CPU's current positions, card space, [x0, y0, x1, y1, ...]. Live view, not a copy. */
  positions: Float32Array | null;
  /** Mean / max particle displacement from the last held frame, for each of the first three morph frames, in CSS px. */
  morphStart: { frame: number; meanPx: number; maxPx: number; meanCard: number }[];
  /** CPU cost of the last simulation step, ms. */
  stepMs: number;
  /** Freeze the rAF loop and drive frames by hand: `manual = true; tick(16.7)`. */
  manual: boolean;
  tick: (dtMs: number) => void;
  /** End the current hold now (the next tick starts a morph). */
  forceMorph: () => void;
  snapshot: () => Float32Array | null;
};

declare global {
  interface Window {
    __hofDebug?: HallOfFameDebug;
  }
}

export default function HallOfFameField({ label }: { label: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<"loading" | "live" | "failed">("loading");
  // Bumped when the WebGL context comes back (or the motion preference flips):
  // the effect tears down and rebuilds on the same canvas.
  const [gen, setGen] = useState(0);
  const [debugOn, setDebugOn] = useState(false);
  const [debugText, setDebugText] = useState("");

  useEffect(() => {
    try {
      setDebugOn(new URLSearchParams(window.location.search).get("hofDebug") === "1");
    } catch {
      /* no location: no overlay */
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const debug = (() => {
      try {
        return new URLSearchParams(window.location.search).get("hofDebug") === "1";
      } catch {
        return false;
      }
    })();
    // Read synchronously — no hook whose first answer is null.
    const motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const reduced = motionQuery?.matches ?? false;

    const dbg: HallOfFameDebug = {
      count: 0,
      card: -1,
      phase: "hold",
      t: 0,
      fps: 0,
      frame: 0,
      lastError: null,
      dpr: 1,
      fishLenPx: 0,
      positions: null,
      morphStart: [],
      stepMs: 0,
      manual: false,
      tick: () => {},
      forceMorph: () => {},
      snapshot: () => null,
    };
    if (debug) window.__hofDebug = dbg;
    const fail = (reason: string, detail?: unknown) => {
      dbg.lastError = reason;
      warn(reason, detail);
      setStatus("failed");
    };

    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) {
      fail("WebGL2 is not available; the field paints nothing");
      return;
    }
    if (gl.isContextLost()) {
      // A previous run's context is still lost; ask for it back and wait for
      // `webglcontextrestored`, which re-runs this effect.
      fail("WebGL2 context is lost; asking for a restore");
      const ext = gl.getExtension("WEBGL_lose_context");
      const onRestored = () => setGen((g) => g + 1);
      canvas.addEventListener("webglcontextrestored", onRestored, { once: true });
      ext?.restoreContext();
      return () => canvas.removeEventListener("webglcontextrestored", onRestored);
    }

    let disposed = false;
    let raf = 0;
    let visible = true;
    let lost = false;
    let mouse = { x: 0, y: 0, on: 0 };

    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    let prog: WebGLProgram | null = null;
    try {
      vs = compile(gl, gl.VERTEX_SHADER, VERT);
      fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
      prog = gl.createProgram();
      if (!prog || !vs || !fs) throw new Error("could not create the shader program");
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(`program did not link: ${gl.getProgramInfoLog(prog) ?? "(no log)"}`);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      return;
    }
    const program: WebGLProgram = prog;
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const u = (n: string) => gl.getUniformLocation(program, n);
    const uFit = u("uFit");
    const uPx = u("uPx");
    const uLen = u("uLen");
    const uHalfH = u("uHalfH");
    const uHead = u("uHead");
    const uDpr = u("uDpr");
    const uTime = u("uTime");
    gl.uniform3f(u("uColor"), INK[0], INK[1], INK[2]);
    gl.uniform1f(u("uWag"), reduced ? 0 : 1);

    // ── Geometry: one unit quad, instanced ─────────────────────────────────
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const bufCorner = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bufCorner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const locCorner = gl.getAttribLocation(program, "aCorner");
    gl.enableVertexAttribArray(locCorner);
    gl.vertexAttribPointer(locCorner, 2, gl.FLOAT, false, 0, 0);

    const bufState = gl.createBuffer();
    const bufPhase = gl.createBuffer();
    const instanced = (name: string, buf: WebGLBuffer | null, size: number, stride: number, offset: number) => {
      const loc = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, 1);
    };

    // ── The simulation (CPU owns the truth) ────────────────────────────────
    let points: Points | null = null;
    let count = 0;
    let aspect = 0.5628;
    let dpr = 1;
    let cardHpx = 1; // CSS px, the card fills the canvas height
    let from = new Float32Array(0);
    let to = new Float32Array(0);
    let cur = new Float32Array(0);
    let prev = new Float32Array(0);
    let disp = new Float32Array(0);
    let inkFrom = new Float32Array(0);
    let inkTo = new Float32Array(0);
    let head = new Float32Array(0);
    let stagger = new Float32Array(0);
    let bulge = new Float32Array(0);
    let state = new Float32Array(0);
    let dbgHold: Float32Array | null = null;

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      // The card fills the canvas height; its width follows the aspect.
      const cardW = (h * aspect) / w;
      gl.uniform2f(uFit, Math.min(1, cardW), Math.min(1, 1 / cardW));
      gl.uniform2f(uPx, 2 / w, 2 / h);
      cardHpx = canvas.clientHeight || 1;
      const cardWcss = cardHpx * aspect;
      const tail = Math.min(TAIL_MAX, Math.max(TAIL_MIN, cardWcss / 90));
      const len = 2 * HEAD_R + tail;
      gl.uniform1f(uLen, len * dpr);
      gl.uniform1f(uHead, HEAD_R * dpr);
      gl.uniform1f(uHalfH, (HEAD_R + 2.0) * dpr);
      gl.uniform1f(uDpr, dpr);
      dbg.dpr = dpr;
      dbg.fishLenPx = len;
    };

    // ── The timeline ───────────────────────────────────────────────────────
    let phase: "hold" | "morph" = "hold";
    let phaseStart = 0;
    let t = 0;
    let lastNow = 0;
    let order: Generator<number> | null = null;
    let morphFrames = 0; // frames since the morph began, for the debug measure
    let fpsFrames = 0;
    let fpsStart = 0;

    /** Begin a morph to card `k` from wherever every particle is right now. */
    const beginMorph = (k: number, now: number) => {
      if (!points) return;
      // from = the particle's current base position (its pointer displacement
      // is kept separately and stays), so the first morph frame is continuous.
      for (let i = 0; i < count * 2; i++) from[i] = cur[i] - disp[i];
      inkFrom.set(inkTo);
      fillCard(points, k, to, inkTo);
      if (dbgHold) {
        dbgHold.set(cur);
        dbg.morphStart = [];
      }
      morphFrames = 0;
      phase = "morph";
      phaseStart = now;
      t = 0;
      dbg.card = k;
      dbg.phase = phase;
    };

    /** One simulation step: positions, repel, headings, into `state`. */
    const step = (dt: number) => {
      const e1 = phase === "morph" ? t : 1;
      const relax = 1 - Math.exp(-dt / REPEL_TAU);
      const mx = mouse.x;
      const my = mouse.y;
      const on = mouse.on > 0.5;
      const hpx = cardHpx;
      for (let i = 0; i < count; i++) {
        const ix = i * 2;
        const iy = ix + 1;
        let bx: number;
        let by: number;
        let e = 1;
        if (e1 < 1) {
          e = morphEase(e1, stagger[i], SPREAD);
          const dx = to[ix] - from[ix];
          const dy = to[iy] - from[iy];
          const s = Math.sin(Math.PI * e) * bulge[i] * BULGE;
          bx = from[ix] + dx * e - dy * s;
          by = from[iy] + dy * e + dx * s;
        } else {
          bx = to[ix];
          by = to[iy];
        }
        // Repel, in isotropic units; the displacement relaxes, never snaps.
        let tx = 0;
        let ty = 0;
        if (on) {
          const ax = bx * aspect - mx;
          const ay = by - my;
          const d = Math.sqrt(ax * ax + ay * ay);
          if (d < REPEL_R && d > 0.0001) {
            const k = ((REPEL_R - d) * REPEL_K) / d;
            tx = (ax * k) / aspect;
            ty = ay * k;
          }
        }
        disp[ix] += (tx - disp[ix]) * relax;
        disp[iy] += (ty - disp[iy]) * relax;
        const x = bx + disp[ix];
        const y = by + disp[iy];
        cur[ix] = x;
        cur[iy] = y;
        // Heading and speed from the frame's motion, in CSS px.
        const vx = (x - prev[ix]) * aspect * hpx;
        const vy = (y - prev[iy]) * hpx;
        const sp = Math.sqrt(vx * vx + vy * vy);
        if (sp > 0.05) head[i] = Math.atan2(vy, vx);
        const o = i * STRIDE;
        state[o] = x;
        state[o + 1] = y;
        state[o + 2] = head[i];
        state[o + 3] = sp;
        state[o + 4] = e < 1 ? inkFrom[i] + (inkTo[i] - inkFrom[i]) * e : inkTo[i];
      }
      prev.set(cur);
      if (dbgHold && phase === "morph" && morphFrames < 3) {
        let sum = 0;
        let max = 0;
        for (let i = 0; i < count; i++) {
          const dx = (cur[i * 2] - dbgHold[i * 2]) * aspect;
          const dy = cur[i * 2 + 1] - dbgHold[i * 2 + 1];
          const d = Math.sqrt(dx * dx + dy * dy);
          sum += d;
          if (d > max) max = d;
        }
        dbg.morphStart.push({ frame: morphFrames, meanCard: sum / count, meanPx: (sum / count) * hpx, maxPx: max * hpx });
      }
      if (phase === "morph") morphFrames++;
    };

    const render = () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, bufState);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, state);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    };

    const frame = (now: number) => {
      if (disposed || lost || !points) return;
      const dt = lastNow ? Math.min(100, now - lastNow) : 16.7;
      lastNow = now;
      if (!reduced) {
        const el = now - phaseStart;
        if (phase === "hold" && el >= HOLD_MS) {
          beginMorph(order!.next().value, now);
        } else if (phase === "morph") {
          t = Math.min(1, el / MORPH_MS);
          if (t >= 1) {
            phase = "hold";
            phaseStart = now;
            dbg.phase = phase;
          }
        }
        gl.uniform1f(uTime, now / 1000);
      }
      dbg.t = t;
      const t0 = debug ? performance.now() : 0;
      step(dt);
      if (debug) dbg.stepMs = performance.now() - t0;
      render();
      dbg.frame++;
      if (debug) {
        fpsFrames++;
        if (now - fpsStart >= 1000) {
          dbg.fps = Math.round((fpsFrames * 1000) / (now - fpsStart));
          fpsFrames = 0;
          fpsStart = now;
          setDebugText(
            `${dbg.count} fish · card ${dbg.card} · ${dbg.phase} t=${dbg.t.toFixed(2)} · ${dbg.fps} fps · dpr ${dbg.dpr} · fish ${dbg.fishLenPx.toFixed(1)}px` +
              ` · step ${dbg.stepMs.toFixed(2)}ms` +
              (dbg.morphStart.length ? ` · morph-start Δ ${dbg.morphStart.map((m) => m.meanPx.toFixed(2)).join("/")}px` : "") +
              (dbg.lastError ? ` · ERROR ${dbg.lastError}` : ""),
          );
        }
      }
    };

    const loop = (now: number) => {
      raf = 0;
      if (disposed || lost || !visible || dbg.manual) return;
      frame(now);
      // Reduced motion: one still picture, redrawn only on resize/visibility.
      if (!reduced) raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      if (!raf && visible && !disposed && !lost && points && !dbg.manual) raf = requestAnimationFrame(loop);
    };

    // Debug hooks: a manual clock so a screenshot can land on an exact frame.
    let virtualNow = 0;
    dbg.tick = (dtMs: number) => {
      if (!points) return;
      if (!virtualNow) virtualNow = lastNow || performance.now();
      virtualNow += dtMs;
      frame(virtualNow);
    };
    dbg.forceMorph = () => {
      phaseStart = -Infinity;
    };
    dbg.snapshot = () => (points ? cur.slice() : null);

    void loadPoints()
      .then((p) => {
        if (disposed) return;
        points = p;
        count = p.points;
        aspect = p.aspect;
        dbg.count = count;
        from = new Float32Array(count * 2);
        to = new Float32Array(count * 2);
        cur = new Float32Array(count * 2);
        prev = new Float32Array(count * 2);
        disp = new Float32Array(count * 2);
        inkFrom = new Float32Array(count);
        inkTo = new Float32Array(count);
        head = new Float32Array(count);
        stagger = new Float32Array(count);
        bulge = new Float32Array(count);
        state = new Float32Array(count * STRIDE);
        if (debug) dbgHold = new Float32Array(count * 2);
        dbg.positions = cur;
        const phaseArr = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          stagger[i] = Math.random();
          bulge[i] = Math.random() * 2 - 1;
          phaseArr[i] = Math.random() * Math.PI * 2;
          head[i] = Math.random() * Math.PI * 2;
        }
        order = cardOrder(p.images, Math.random);
        const first = order.next().value;
        fillCard(p, first, to, inkTo);
        dbg.card = first;
        if (reduced) {
          cur.set(to);
        } else {
          // Start scattered: every fish swims in from a random spot.
          for (let i = 0; i < count * 2; i++) cur[i] = Math.random();
        }
        prev.set(cur);
        inkFrom.set(inkTo);

        gl.bindBuffer(gl.ARRAY_BUFFER, bufState);
        gl.bufferData(gl.ARRAY_BUFFER, state.byteLength, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, bufPhase);
        gl.bufferData(gl.ARRAY_BUFFER, phaseArr, gl.STATIC_DRAW);
        instanced("aState", bufState, 4, STRIDE * 4, 0);
        instanced("aInk", bufState, 1, STRIDE * 4, 16);
        instanced("aPhase", bufPhase, 1, 0, 0);
        resize();

        const now = performance.now();
        if (reduced) {
          phase = "hold";
          t = 1;
        } else {
          // The fly-in is a morph from the scatter.
          from.set(cur);
          if (dbgHold) dbgHold.set(cur);
          phase = "morph";
          t = 0;
        }
        phaseStart = now;
        dbg.phase = phase;
        // Draw NOW — not after an observer fires, not after a hook settles.
        frame(now);
        setStatus("live");
        kick();
      })
      .catch((e: unknown) => {
        if (disposed) return;
        fail(e instanceof Error ? e.message : String(e));
      });

    const ro = new ResizeObserver(() => {
      if (!points) return;
      resize();
      if (reduced) frame(performance.now());
      kick();
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) {
        // Do not count the time spent off screen as a hold.
        phaseStart = performance.now() - (phase === "morph" ? t * MORPH_MS : 0);
        lastNow = 0;
        kick();
      }
    });
    io.observe(canvas);

    const onMove = (e: PointerEvent) => {
      if (reduced) return;
      const r = canvas.getBoundingClientRect();
      // Card space: the card fills the height, centred horizontally.
      const cardWpx = r.height * aspect;
      const x0 = r.left + (r.width - cardWpx) / 2;
      const cx = (e.clientX - x0) / cardWpx;
      const cy = (e.clientY - r.top) / r.height;
      mouse = { x: cx * aspect, y: cy, on: 1 };
    };
    const onLeave = () => {
      mouse = { ...mouse, on: 0 };
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    const onLost = (e: Event) => {
      e.preventDefault();
      lost = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      fail("WebGL context lost; will rebuild when it is restored");
    };
    const onRestored = () => {
      setGen((g) => g + 1);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    const onMotionChange = () => setGen((g) => g + 1);
    motionQuery?.addEventListener?.("change", onMotionChange);

    return () => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      motionQuery?.removeEventListener?.("change", onMotionChange);
      if (debug && window.__hofDebug === dbg) delete window.__hofDebug;
      // Free the GPU objects but keep the context: a rebuild (StrictMode's
      // double effect, a restored context, a motion flip) reuses this canvas,
      // and a deliberately lost context is exactly the empty field this once
      // showed the owner.
      if (!lost && !gl.isContextLost()) {
        gl.deleteProgram(program);
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        for (const b of [bufCorner, bufState, bufPhase]) gl.deleteBuffer(b);
        gl.deleteVertexArray(vao);
      }
    };
  }, [gen]);

  return (
    <>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        data-hall-of-fame-field={status}
        className="block h-full w-full transition-opacity duration-700"
        style={{ opacity: status === "live" ? 1 : 0 }}
      />
      {debugOn ? (
        <div
          data-hall-of-fame-debug=""
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2 start-2 end-2 rounded-md px-2 py-1 font-mono text-[11px] leading-snug"
          style={{ background: "var(--landing-blue)", color: "#FFFFFF" }}
        >
          {debugText || `status ${status}`}
        </div>
      ) : null}
    </>
  );
}
