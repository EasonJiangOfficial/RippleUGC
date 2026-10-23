"use client";

/**
 * THE HALL OF FAME FIELD — a school of 48,000 fish that keeps becoming a
 * different creator.
 *
 * Owner, 2026-09-03: *"a particle field that arranges all the particles to
 * match the images, the 18 images, and then it rearranges itself in random
 * orders ... the particles should match the shape of the images. I don't want
 * it to really use the images."*
 * Owner, 2026-09-04: *"Make the school of fish. Make the image size literally
 * the entire left-hand side of the screen so you need way more fish pixel
 * things."* · *"if you make the particles have triangles attached to them to
 * make it look like fins of fish, it kind of makes sense because then
 * everything fits together in terms of the story. If it's underwater then
 * these particles are like fish underwater and it's also a callback to the
 * hero section."* · *"did I name the image files? If I did, put the name with
 * text over it. The text should be pretty visible. I want to kind of honor
 * these UGC creators."*
 *
 * The photos never load: `scripts/build-hall-of-fame-points.mts` sampled each
 * card into exactly 48,000 points (x, y, ink) once, and that 4.3 MB file plus
 * a manifest of names is all the browser sees.
 *
 * How it moves. The GPU owns the motion. Every fish carries where it is
 * leaving FROM (position, heading, ink — a snapshot) and where it is going TO
 * (a slice of the one big card buffer); the vertex shader evaluates its path
 * at the morph's progress `uT`: a smoothstep ease with a sweep stagger, a
 * sideways bulge of its own, and a shared current (`schoolFlow`) so a patch
 * of the school turns together. The path is exactly on the old card at e = 0
 * and exactly on the new one at e = 1, so a morph that runs to completion
 * needs no CPU at all to start the next: the snapshot IS the last card. A
 * morph that is cut short (the fly-in, `forceMorph`) is snapshotted on the
 * CPU with the same math (`fishPosition` in hall-of-fame-order.ts), so the
 * first frame of the next morph is still one frame of motion from the last,
 * never a reset. The pointer pushes the school aside in the shader; the push
 * follows a smoothed pointer, so it never snaps.
 *
 * How it draws. One instanced draw call: a unit quad per fish, rotated to its
 * heading (the path's tangent; while the fish has not left yet, the heading it
 * arrived with, turning as it goes). The fragment shader carves the quad into
 * a fish — a slim teardrop body, a forked tail fin that wags while travelling
 * and barely while held, a dorsal fin and a smaller belly fin — about four
 * CSS px nose to tail at a 500 px card (a 2.7 px body), Klein-blue
 * ink on white; the point's ink is its alpha, which is how tone reads.
 *
 * The caption. The current card's name and handle sit over the field's lower
 * start corner, crossfading in step with each morph, driven by the same order
 * state as the fish (not a second clock). Names are proper nouns: they live in
 * the manifest, not the catalogues, and the node is marked `lang="zxx"`.
 *
 * Robustness (the owner's Chrome once showed an empty field): it draws the
 * moment the points arrive, without waiting for an observer or a hook to
 * settle; every failure to draw is a `console.warn` with the reason; a lost
 * context rebuilds on restore; `?hofDebug=1` overlays count, card, fps and the
 * last error, and exposes `window.__hofDebug` for measurement.
 *
 * Reduced motion holds one card, fish still, no wag. Without WebGL2 nothing is
 * painted here at all — the copy stands alone.
 */

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

import {
  FLOW_AMP,
  MORPH_BULGE,
  MORPH_SPREAD,
  cardOrder,
  fishPosition,
  morphEase,
  morphStagger,
} from "./hall-of-fame-order";
import { decodeInWorker, useNearViewport, warmAssets, whenIdle } from "./warm-ahead";

const POINTS_URL = "/landing/hall-of-fame/points.bin";
const MANIFEST_URL = "/landing/hall-of-fame/manifest.json";
const HOLD_MS = 3500;
const MORPH_MS = 1800;
/** Pointer repel: radius and push, in isotropic card units (card height = 1). */
const REPEL_R = 0.16;
const REPEL_K = 0.55;
/** How fast the (smoothed) pointer follows the real one (ms to ~63 %). */
const POINTER_TAU = 110;
/** Overall ink strength; 48,000 overlapping fish saturate fast. */
const INK_ALPHA = 0.62;
/** International Klein Blue, `--landing-blue`, as 0..1 RGB. */
const INK: [number, number, number] = [0 / 255, 47 / 255, 167 / 255];
/**
 * The fish, in fish units (1 unit ≈ 1 CSS px at a 500 px wide card): the quad's
 * half extents. The height has to clear the tail fin (1.05) PLUS its full wag
 * (0.5), or the quad crops the wag at the extremes.
 */
const FISH_HALF_LEN = 2.6;
const FISH_HALF_H = 1.7;
/** How far back along the path the tangent is sampled, in eased progress. */
const TANGENT_DE = 0.01;
/** Over how much eased progress a fish turns from its arrival heading to its new path. */
const TURN_E = 0.04;

const VERT = /* glsl */ `#version 300 es
precision highp float;
in vec2 aCorner;   // unit quad, -1..1
in vec4 aFrom;     // x, y (card space), heading (rad, y down), ink — the snapshot
in vec3 aTo;       // x, y, ink — the card being formed
in vec3 aRand;     // stagger lottery 0..1, bulge -1..1, wag phase
uniform vec2 uFit;     // card space → NDC scale
uniform vec2 uPx;      // device px → NDC
uniform float uAspect; // card width / height
uniform float uT;      // morph progress 0..1 (1 while held)
uniform float uTPrev;  // progress last frame (== uT while held)
uniform vec2 uDir;     // the stagger's sweep direction
uniform float uSeed;   // picks this morph's current
uniform vec3 uMouse;   // x (card × aspect), y, strength 0..1
uniform float uCardPx; // card height, CSS px
uniform vec2 uHalf;    // quad half extents, device px
out vec2 vLocal;       // device px; x along the fish (tail −, nose +), y across
out float vInk;
out float vPhase;
out float vSpeed;

const float PI = 3.14159265;
const float SPREAD = ${MORPH_SPREAD.toFixed(3)};
const float BULGE = ${MORPH_BULGE.toFixed(3)};
const float AMP = ${FLOW_AMP.toFixed(4)};

// ── Copies of hall-of-fame-order.ts; the CPU snapshot uses those. ──
float ease(float t, float st) {
  float e = clamp((t - st * SPREAD) / (1.0 - SPREAD), 0.0, 1.0);
  return e * e * (3.0 - 2.0 * e);
}
vec2 flow(vec2 q) {
  float s = uSeed * 6.2831853;
  float u = sin(q.x * 5.1 + q.y * 2.3 + s) + 0.5 * sin(q.y * 9.7 - s * 1.7 + q.x * 3.1);
  float v = cos(q.y * 4.3 - q.x * 2.9 + s * 1.3) + 0.5 * cos(q.x * 8.9 + s + q.y * 2.7);
  return vec2(u, v);
}
float stagger() {
  float sweep = clamp(dot(aFrom.xy - 0.5, uDir) * 1.25 + 0.5, 0.0, 1.0);
  return 0.65 * sweep + 0.35 * aRand.x;
}
vec2 pos(float e) {
  vec2 d = aTo.xy - aFrom.xy;
  vec2 q = aFrom.xy + d * e;
  float w = sin(PI * e);
  return q + w * (vec2(-d.y, d.x) * aRand.y * BULGE + flow(q) * AMP);
}

void main() {
  float st = stagger();
  float e = ease(uT, st);
  float ep = ease(uTPrev, st);
  vec2 p = pos(e);
  vec2 pp = pos(ep);
  // Heading: the path's tangent (screen space, y down), blended from the
  // heading the fish arrived with as it sets off.
  vec2 tv = (p - pos(max(e - ${TANGENT_DE.toFixed(3)}, 0.0))) * vec2(uAspect, 1.0);
  vec2 hFrom = vec2(cos(aFrom.z), sin(aFrom.z));
  float tl = length(tv);
  vec2 tDir = tl > 1e-7 ? tv / tl : hFrom;
  vec2 hv = mix(hFrom, tDir, smoothstep(0.0, ${TURN_E.toFixed(3)}, e));
  float hl = length(hv);
  hv = hl > 1e-5 ? hv / hl : hFrom;
  // Speed in CSS px this frame, for the tail.
  float speed = length((p - pp) * vec2(uAspect, 1.0)) * uCardPx;
  // The pointer pushes the school aside.
  vec2 a = vec2(p.x * uAspect, p.y) - uMouse.xy;
  float dm = length(a);
  if (uMouse.z > 0.001 && dm < ${REPEL_R.toFixed(3)} && dm > 1e-4) {
    float k = (${REPEL_R.toFixed(3)} - dm) * ${REPEL_K.toFixed(3)} / dm * uMouse.z;
    p += vec2(a.x * k / uAspect, a.y * k);
  }
  vec2 c = vec2((p.x - 0.5) * 2.0 * uFit.x, (0.5 - p.y) * 2.0 * uFit.y);
  vec2 local = aCorner * uHalf;
  vec2 rot = vec2(local.x * hv.x - local.y * hv.y, local.x * hv.y + local.y * hv.x);
  gl_Position = vec4(c + vec2(rot.x * uPx.x, -rot.y * uPx.y), 0.0, 1.0);
  vLocal = local;
  vInk = mix(aFrom.w, aTo.z, e);
  vPhase = aRand.z;
  vSpeed = speed;
}`;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vLocal;
in float vInk;
in float vPhase;
in float vSpeed;
uniform vec3 uColor;
uniform float uUnit;  // device px per fish unit
uniform float uTime;  // seconds
uniform float uWag;   // 0 under reduced motion
uniform float uAlpha;
out vec4 outColor;
void main() {
  vec2 l = vLocal / uUnit;                    // fish units: nose at +2.2, tail tip at -2.2
  float travel = clamp(vSpeed / 1.5, 0.0, 1.0);
  float amp = uWag * mix(0.05, 0.5, travel);
  float freq = mix(4.0, 16.0, travel);
  float wag = amp * sin(uTime * freq + vPhase);
  float x = l.x;
  // The tail bends, the nose does not.
  float back = clamp((-x - 0.2) / 2.0, 0.0, 1.0);
  float y = l.y - wag * back * back;
  float ay = abs(y);
  float hw;        // half-width of the fish at this x
  float cut = 0.0; // the tail's fork
  if (x > -1.0) {
    // Body: a teardrop three quarters of the fish long, widest a little behind
    // the middle (half-width 0.60 at x = 0.68), pinching to nothing at the
    // peduncle. The BODY has to be the mass — two earlier cuts failed the other
    // way round: a 1.1 body with a 0.70 dorsal read at a 3x zoom as a plain
    // ellipse with a stub, and a 0.98 body with a 1.02 dorsal read as a sprig.
    float u = (x + 1.0) / 3.2;
    hw = 1.24 * pow(u, 0.55) * sqrt(max(0.0, 1.0 - u));
    // The triangles the owner asked for, sized as caricature rather than
    // anatomy: a dorsal standing 0.36 clear of the back (~60 % of the body's
    // depth) and a smaller pelvic one 0.16 under the belly. Anything that only
    // grazes the silhouette is invisible at four CSS px.
    float fin = 0.95 * clamp(1.0 - abs(x - 0.35) / 0.55, 0.0, 1.0);
    float belly = 0.74 * clamp(1.0 - abs(x - 0.25) / 0.32, 0.0, 1.0);
    if (hw > 0.05) hw = max(hw, y < 0.0 ? fin : belly);
  } else {
    // Tail fin: a straight-sided triangle opening backward from a narrow
    // peduncle, notched at the tip. The fork is 43 % deep — enough to read as a
    // V at a zoom, not so deep that the tail splits into two prongs.
    float s = (-x - 1.0) / 1.2;
    hw = mix(0.12, 1.05, s);
    cut = 0.45 * max(0.0, (s - 0.5) / 0.5);
  }
  if (x > 2.2 || x < -2.2) hw = 0.0;
  float a = 1.0 - smoothstep(hw * uUnit - 0.6, hw * uUnit + 0.6, ay * uUnit);
  if (cut > 0.0) a *= smoothstep(cut * uUnit - 0.6, cut * uUnit + 0.6, ay * uUnit);
  float alpha = a * uAlpha * (0.3 + 0.7 * vInk);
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

export type HallOfFameCard = { name: string; handle: string };
type Manifest = { images: number; points: number; aspect: number; cards?: HallOfFameCard[] };
/** All cards, unpacked once: (x, y, ink) × points × images. */
type Points = Manifest & { all: Float32Array };

/** The big file is cached hard, keyed by the manifest's count, so the warm-up
    fetch and the real one are the same cache entry. */
const pointsUrl = (m: Manifest) => `${POINTS_URL}?v=${m.images}x${m.points}`;

/** The manifest is small and revalidated. */
async function loadManifest(): Promise<Manifest> {
  const m = await fetch(MANIFEST_URL, { cache: "no-cache" });
  if (!m.ok) throw new Error(`manifest fetch failed: HTTP ${m.status}`);
  return (await m.json()) as Manifest;
}

/**
 * Unpack points.bin: five bytes per fish (x and y as u16, ink as u8) into
 * three floats. 912,000 fish, so ~2.7M float writes — measured at ~190 ms as
 * ONE main-thread task, which is a visible stall in the middle of a scroll.
 *
 * ⚠️ THIS FUNCTION IS STRINGIFIED INTO A WORKER (see `decodeInWorker`). It may
 * not close over anything — no imports, no constants, no other function. The
 * count comes from the byte length rather than the manifest for exactly that
 * reason; `loadPoints` checks the result against the manifest afterwards.
 */
function decodePoints(buf: ArrayBuffer): { result: Float32Array; transfer: Transferable[] } {
  const data = new DataView(buf);
  const n = Math.floor(buf.byteLength / 5);
  const all = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    all[i * 3] = data.getUint16(i * 5, true) / 65535;
    all[i * 3 + 1] = data.getUint16(i * 5 + 2, true) / 65535;
    all[i * 3 + 2] = data.getUint8(i * 5 + 4) / 255;
  }
  return { result: all, transfer: [all.buffer] };
}

async function loadPoints(): Promise<Points> {
  const manifest = await loadManifest();
  const all = await decodeInWorker(pointsUrl(manifest), decodePoints);
  const n = manifest.images * manifest.points;
  if (all.length !== n * 3) {
    throw new Error(`points.bin holds ${all.length / 3} points, manifest says ${n}`);
  }
  return { ...manifest, all };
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
  /** One fish unit in CSS px (a fish is ~4.2 units long). */
  fishUnitPx: number;
  /** Mean / max fish displacement from the last held frame, for each of the first three morph frames, in CSS px. */
  morphStart: { frame: number; meanPx: number; maxPx: number; meanCard: number }[];
  /** CPU cost of the last morph-start snapshot, ms. */
  snapshotMs: number;
  /** Freeze the rAF loop and drive frames by hand: `manual = true; tick(16.7)`. */
  manual: boolean;
  /** Draw every fish this many times bigger (a magnifier for the fins); call `resize()` after. */
  zoom: number;
  resize: () => void;
  /** Draw only the first N fish (0 = all), so the magnified fish can be seen one by one. */
  drawCount: number;
  tick: (dtMs: number) => void;
  /** End the current hold now (the next tick starts a morph). */
  forceMorph: () => void;
  /** Where every fish is right now (base position, card space, no pointer push). Computed on the CPU. */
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
  /** The card the fish are forming (or holding), for the caption. */
  const [caption, setCaption] = useState<(HallOfFameCard & { key: number }) | null>(null);

  /* ── STREAM AND WARM AHEAD ────────────────────────────────────────────────
     Owner, 2026-09-04, asked whether a loading screen should hold the site
     back, then ruled it out — *"I want it to be a smooth scrolling
     experience though"* — and chose the other option: *"Okay stream and warm
     ahead then."*

     So the 4.45 MB of fish is split in two, and neither half lands on the
     critical path:

       · the BYTES are warmed after the first idle moment, one fetch, low
         priority, skipped entirely on a metered or 2g connection, so they are
         already in the HTTP cache long before anyone scrolls here;
       · the DECODE and the GPU upload wait until the section is within two
         viewports, and the decode then runs in a worker.

     Measured (dev server, 1440x900, cache disabled, no scrolling): before
     this, points.bin was fetched at High priority from the mount effect and
     unpacked on the main thread as one ~190 ms task. */
  const gate = useRef<{ near: Promise<void>; open: () => void } | null>(null);
  if (!gate.current) {
    let open!: () => void;
    const near = new Promise<void>((resolve) => {
      open = resolve;
    });
    gate.current = { near, open };
  }
  const nearViewport = useNearViewport(canvasRef, 2);
  useEffect(() => {
    if (nearViewport) gate.current?.open();
  }, [nearViewport]);

  // The manifest names the points file's cache key, so it has to be read
  // before the big file can be warmed. It is under 2 KB and revalidated
  // anyway; `whenIdle` keeps even that off the hydration thread.
  useEffect(() => {
    let stopWarm = () => {};
    let cancelled = false;
    const cancelIdle = whenIdle(() => {
      void loadManifest()
        .then((m) => {
          if (!cancelled) stopWarm = warmAssets([pointsUrl(m)]);
        })
        .catch(() => {
          /* the real load will report the failure; a warm-up stays silent */
        });
    });
    return () => {
      cancelled = true;
      cancelIdle();
      stopWarm();
    };
  }, []);

  useEffect(() => {
    try {
      setDebugOn(new URLSearchParams(window.location.search).get("hofDebug") === "1");
    } catch {
      /* no location: no overlay */
    }
  }, []);

  useEffect(() => {
    // Keep shaders, buffers and the context off the initial page load too.
    // The one-way proximity hook opens early and stays open for restoration.
    if (!nearViewport) return;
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
      fishUnitPx: 0,
      morphStart: [],
      snapshotMs: 0,
      manual: false,
      zoom: 1,
      resize: () => {},
      drawCount: 0,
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
    // The real pointer (target) and the smoothed one the shader sees.
    const mouse = { x: 0, y: 0, on: 0 };
    const pointer = { x: 0, y: 0, on: 0 };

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
    const uAspect = u("uAspect");
    const uT = u("uT");
    const uTPrev = u("uTPrev");
    const uDir = u("uDir");
    const uSeed = u("uSeed");
    const uMouse = u("uMouse");
    const uCardPx = u("uCardPx");
    const uHalf = u("uHalf");
    const uUnit = u("uUnit");
    const uTime = u("uTime");
    gl.uniform3f(u("uColor"), INK[0], INK[1], INK[2]);
    gl.uniform1f(u("uWag"), reduced ? 0 : 1);
    gl.uniform1f(u("uAlpha"), INK_ALPHA);
    gl.uniform3f(uMouse, 0, 0, 0);

    // ── Geometry: one unit quad, instanced ─────────────────────────────────
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const bufCorner = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bufCorner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const locCorner = gl.getAttribLocation(program, "aCorner");
    gl.enableVertexAttribArray(locCorner);
    gl.vertexAttribPointer(locCorner, 2, gl.FLOAT, false, 0, 0);

    const bufFrom = gl.createBuffer();
    const bufTo = gl.createBuffer();
    const bufRand = gl.createBuffer();
    const locTo = gl.getAttribLocation(program, "aTo");
    const instanced = (name: string, buf: WebGLBuffer | null, size: number, stride: number, offset: number) => {
      const loc = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, 1);
    };

    // ── The state the CPU keeps ────────────────────────────────────────────
    let points: Points | null = null;
    let count = 0;
    let aspect = 0.5628;
    let dpr = 1;
    let cardHpx = 1; // CSS px, the card fills the canvas height
    let unitPx = 1; // CSS px per fish unit
    let from = new Float32Array(0); // x, y, heading, ink per fish — the snapshot
    let rand = new Float32Array(0); // stagger lottery, bulge, phase per fish
    let card = -1; // the card being formed
    let seed = 0;
    let dir: [number, number] = [1, 0];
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
      // The card fills the canvas height, centred; a canvas narrower than that
      // fits the card to its width instead.
      const cardW = (h * aspect) / w;
      const fit = Math.min(1, 1 / cardW);
      gl.uniform2f(uFit, cardW * fit, fit);
      gl.uniform2f(uPx, 2 / w, 2 / h);
      gl.uniform1f(uAspect, aspect);
      cardHpx = (canvas.clientHeight || 1) * fit;
      // Fish scale with the card, within reason: ~4.2 CSS px long at a 500 px card.
      unitPx = Math.min(1.1, Math.max(0.7, (cardHpx * aspect) / 500)) * dbg.zoom;
      gl.uniform1f(uCardPx, cardHpx);
      gl.uniform1f(uUnit, unitPx * dpr);
      gl.uniform2f(uHalf, FISH_HALF_LEN * unitPx * dpr, FISH_HALF_H * unitPx * dpr);
      dbg.dpr = dpr;
      dbg.fishUnitPx = unitPx;
    };

    // ── The timeline ───────────────────────────────────────────────────────
    let phase: "hold" | "morph" = "hold";
    let phaseStart = 0;
    let t = 1;
    let tPrev = 1;
    let lastNow = 0;
    let order: Generator<number> | null = null;
    let morphFrames = 0; // frames since the morph began, for the debug measure
    let fpsFrames = 0;
    let fpsStart = 0;

    const cardBase = (k: number) => k * count * 3;

    /** Where fish `i` is at morph progress `tt` on the CURRENT morph (base position, no push); returns its eased progress. */
    const evalFish = (i: number, tt: number, out: Float32Array, o: number) => {
      const all = points!.all;
      const b = cardBase(card) + i * 3;
      const fx = from[i * 4];
      const fy = from[i * 4 + 1];
      const e = morphEase(tt, morphStagger(fx, fy, dir[0], dir[1], rand[i * 3]), MORPH_SPREAD);
      const [x, y] = fishPosition(fx, fy, all[b], all[b + 1], e, rand[i * 3 + 1], seed);
      out[o] = x;
      out[o + 1] = y;
      return e;
    };

    /**
     * Snapshot: every fish's position, heading and ink at progress `tt` of the
     * current morph, written into `from` — the same math as the shader, so the
     * next morph's first frame continues this one.
     */
    const snapshotInto = (tt: number) => {
      const all = points!.all;
      const p = new Float32Array(2);
      for (let i = 0; i < count; i++) {
        const o = i * 4;
        const b = cardBase(card) + i * 3;
        const fx = from[o];
        const fy = from[o + 1];
        const e = evalFish(i, tt, p, 0);
        // The tangent, as the shader takes it: back along the path by TANGENT_DE.
        const [qx, qy] = fishPosition(fx, fy, all[b], all[b + 1], Math.max(e - TANGENT_DE, 0), rand[i * 3 + 1], seed);
        const tx = (p[0] - qx) * aspect;
        const ty = p[1] - qy;
        const tl = Math.hypot(tx, ty);
        let hx = Math.cos(from[o + 2]);
        let hy = Math.sin(from[o + 2]);
        if (tl > 1e-7) {
          const k = Math.min(1, Math.max(0, e / TURN_E));
          const w = k * k * (3 - 2 * k);
          const mx = hx + (tx / tl - hx) * w;
          const my = hy + (ty / tl - hy) * w;
          const ml = Math.hypot(mx, my);
          if (ml > 1e-5) {
            hx = mx / ml;
            hy = my / ml;
          }
        }
        from[o] = p[0];
        from[o + 1] = p[1];
        from[o + 2] = Math.atan2(hy, hx);
        from[o + 3] += (all[b + 2] - from[o + 3]) * e;
      }
    };

    const uploadFrom = () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, bufFrom);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, from);
    };

    const pointTo = (k: number) => {
      card = k;
      gl.bindBuffer(gl.ARRAY_BUFFER, bufTo);
      gl.enableVertexAttribArray(locTo);
      gl.vertexAttribPointer(locTo, 3, gl.FLOAT, false, 12, cardBase(k) * 4);
      gl.vertexAttribDivisor(locTo, 1);
    };

    const newCurrent = () => {
      seed = Math.random();
      const a = Math.random() * Math.PI * 2;
      dir = [Math.cos(a), Math.sin(a)];
      gl.uniform1f(uSeed, seed);
      gl.uniform2f(uDir, dir[0], dir[1]);
    };

    /** Begin a morph to card `k` from wherever every fish is right now. */
    const beginMorph = (k: number, now: number) => {
      if (!points) return;
      const t0 = performance.now();
      // A finished morph is already exactly on its card, but a cut-short one
      // (the fly-in, forceMorph) is not: snapshot at the current progress.
      snapshotInto(t);
      uploadFrom();
      dbg.snapshotMs = performance.now() - t0;
      if (dbgHold) {
        for (let i = 0; i < count; i++) {
          dbgHold[i * 2] = from[i * 4];
          dbgHold[i * 2 + 1] = from[i * 4 + 1];
        }
        dbg.morphStart = [];
      }
      pointTo(k);
      newCurrent();
      morphFrames = 0;
      phase = "morph";
      phaseStart = now;
      t = 0;
      tPrev = 0;
      dbg.card = k;
      dbg.phase = phase;
      const label = points.cards?.[k];
      setCaption(label ? { ...label, key: now } : null);
    };

    const render = () => {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, dbg.drawCount > 0 ? Math.min(count, dbg.drawCount) : count);
    };

    const frame = (now: number) => {
      if (disposed || lost || !points) return;
      const dt = lastNow ? Math.min(100, now - lastNow) : 16.7;
      lastNow = now;
      tPrev = t;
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
        // The pointer the shader sees follows the real one; the push relaxes.
        const relax = 1 - Math.exp(-dt / POINTER_TAU);
        if (mouse.on > 0.5 && pointer.on < 0.01) {
          // Re-entry: start the push where the pointer is, not where it left.
          pointer.x = mouse.x;
          pointer.y = mouse.y;
        }
        pointer.x += (mouse.x - pointer.x) * relax;
        pointer.y += (mouse.y - pointer.y) * relax;
        pointer.on += (mouse.on - pointer.on) * relax;
        gl.uniform3f(uMouse, pointer.x, pointer.y, pointer.on);
      }
      gl.uniform1f(uT, t);
      gl.uniform1f(uTPrev, tPrev);
      dbg.t = t;
      render();
      dbg.frame++;
      if (dbgHold && phase === "morph" && morphFrames < 3) {
        const tmp = new Float32Array(2);
        let sum = 0;
        let max = 0;
        for (let i = 0; i < count; i++) {
          evalFish(i, t, tmp, 0);
          const dx = (tmp[0] - dbgHold[i * 2]) * aspect;
          const dy = tmp[1] - dbgHold[i * 2 + 1];
          const d = Math.sqrt(dx * dx + dy * dy);
          sum += d;
          if (d > max) max = d;
        }
        dbg.morphStart.push({ frame: morphFrames, meanCard: sum / count, meanPx: (sum / count) * cardHpx, maxPx: max * cardHpx });
      }
      if (phase === "morph") morphFrames++;
      if (debug) {
        fpsFrames++;
        if (now - fpsStart >= 1000) {
          dbg.fps = Math.round((fpsFrames * 1000) / (now - fpsStart));
          fpsFrames = 0;
          fpsStart = now;
          setDebugText(
            `${dbg.count} fish · card ${dbg.card} · ${dbg.phase} t=${dbg.t.toFixed(2)} · ${dbg.fps} fps · dpr ${dbg.dpr} · unit ${dbg.fishUnitPx.toFixed(2)}px` +
              ` · snapshot ${dbg.snapshotMs.toFixed(1)}ms` +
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
    dbg.resize = () => {
      if (points) resize();
    };
    dbg.snapshot = () => {
      if (!points) return null;
      const out = new Float32Array(count * 2);
      for (let i = 0; i < count; i++) evalFish(i, t, out, i * 2);
      return out;
    };

    void gate
      .current!.near.then(loadPoints)
      .then((p) => {
        if (disposed) return;
        points = p;
        count = p.points;
        aspect = p.aspect;
        dbg.count = count;
        from = new Float32Array(count * 4);
        rand = new Float32Array(count * 3);
        if (debug) dbgHold = new Float32Array(count * 2);
        for (let i = 0; i < count; i++) {
          rand[i * 3] = Math.random();
          rand[i * 3 + 1] = Math.random() * 2 - 1;
          rand[i * 3 + 2] = Math.random() * Math.PI * 2;
        }
        order = cardOrder(p.images, Math.random);
        const first = order.next().value;

        gl.bindBuffer(gl.ARRAY_BUFFER, bufTo);
        gl.bufferData(gl.ARRAY_BUFFER, p.all, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, bufRand);
        gl.bufferData(gl.ARRAY_BUFFER, rand, gl.STATIC_DRAW);
        instanced("aRand", bufRand, 3, 12, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, bufFrom);
        gl.bufferData(gl.ARRAY_BUFFER, from.byteLength, gl.DYNAMIC_DRAW);
        instanced("aFrom", bufFrom, 4, 16, 0);
        pointTo(first);
        newCurrent();
        resize();

        const b0 = cardBase(first);
        for (let i = 0; i < count; i++) {
          const o = i * 4;
          if (reduced) {
            from[o] = p.all[b0 + i * 3];
            from[o + 1] = p.all[b0 + i * 3 + 1];
          } else {
            // Start scattered: every fish swims in from a random spot.
            from[o] = Math.random();
            from[o + 1] = Math.random();
          }
          from[o + 2] = Math.random() * Math.PI * 2;
          from[o + 3] = p.all[b0 + i * 3 + 2];
        }
        uploadFrom();
        if (dbgHold) {
          for (let i = 0; i < count; i++) {
            dbgHold[i * 2] = from[i * 4];
            dbgHold[i * 2 + 1] = from[i * 4 + 1];
          }
        }
        dbg.card = first;
        const label = p.cards?.[first];
        setCaption(label ? { ...label, key: 0 } : null);

        const now = performance.now();
        if (reduced) {
          phase = "hold";
          t = 1;
          tPrev = 1;
        } else {
          // The fly-in is a morph from the scatter.
          phase = "morph";
          t = 0;
          tPrev = 0;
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
      // Card space: the card fills the height (or the width, when narrower), centred.
      const cardHcss = Math.min(r.height, r.width / aspect);
      const cardWcss = cardHcss * aspect;
      const x0 = r.left + (r.width - cardWcss) / 2;
      const y0 = r.top + (r.height - cardHcss) / 2;
      mouse.x = ((e.clientX - x0) / cardWcss) * aspect;
      mouse.y = (e.clientY - y0) / cardHcss;
      mouse.on = 1;
    };
    const onLeave = () => {
      mouse.on = 0;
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
        for (const b of [bufCorner, bufFrom, bufTo, bufRand]) gl.deleteBuffer(b);
        gl.deleteVertexArray(vao);
      }
    };
  }, [gen, nearViewport]);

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
      {/* The creator's name, over the field's lower start corner. Proper
          nouns from the manifest, not the catalogues: `lang="zxx"` (no
          linguistic content) so no translation layer touches them.

          ⚠️ THE INSET IS THE GUTTER, NEVER `--landing-edge`, AND THAT IS A
          CORRECTION. `--landing-edge` is the distance from the VIEWPORT edge
          to the page's centred content axis, so it is only right for a box
          that spans the whole viewport. This caption lives inside the field
          COLUMN, which is half the viewport (owner, 2026-09-04: *"half of the
          viewport to be the pixel field"*), and at 2000px the edge is 380px —
          a measured capture put the name 380px into a 1000px column, a third
          of the way across the portrait instead of against its start edge.
          The gutter is the column's own inset and is what the copy column
          reads on the other side, so both halves sit on the same rhythm.
          `-3rem` cancels the `p-12` the white halo needs.

          Owner, 2026-09-04, once the portrait went back to fitted-to-height
          inside the half: *"move this back to the original position"* and
          then, on seeing it at the content axis, *"center this horizontally"*.
          So the box is centred on the field column (start 50%, pulled back by
          half its own width; the rtl variant pulls the other way) and the
          words are centred inside it, under the portrait's middle. The halo
          keeps its shrink-wrapped box, so `closest-side` stays a small
          ellipse and does not become a white band across the half. */}
      <div
        data-hall-of-fame-caption=""
        aria-live="polite"
        lang="zxx"
        translate="no"
        className="pointer-events-none absolute bottom-[calc(var(--landing-gutter)*0.9-3rem)] start-1/2 -translate-x-1/2 p-12 text-center rtl:translate-x-1/2"
        style={{
          opacity: status === "live" ? 1 : 0,
          transition: "opacity 700ms",
          /* A halo, not a chip. The first cut put the name on a translucent
             rounded plate, and a 1440 capture showed a grey rectangle with a
             hard edge cutting across the portrait — a UI control sitting on
             the artwork, which is the opposite of the owner's *"I want to kind
             of honor these UGC creators"*. This is the corner of the water
             going white instead: an ellipse inscribed in the padded box
             (`closest-side`, so it is symmetric in both writing directions)
             that is opaque under the words and gone before the box ends. */
          background:
            "radial-gradient(closest-side, #FFFFFF 0%, #FFFFFF 46%, color-mix(in srgb, #FFFFFF 82%, transparent) 72%, transparent 100%)",
        }}
      >
        <div className="grid">
          {/* `wait`: the name leaves as the fish leave and arrives as they
              arrive; two names never overlap. Each leg is half a morph. */}
          <AnimatePresence mode="wait" initial={false}>
            {caption ? (
              <motion.div
                key={caption.key}
                className="[grid-area:1/1] whitespace-nowrap"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: MORPH_MS / 1000 / 2, ease: [0.22, 1, 0.36, 1] }}
              >
                <p className="text-[clamp(1.5rem,2.6vw,2.5rem)] font-extrabold leading-none tracking-[-0.03em] text-[var(--landing-blue)]">
                  {caption.name || caption.handle}
                </p>
                {caption.name && caption.handle ? <p className="mt-1.5 text-[clamp(0.95rem,1.2vw,1.125rem)] font-medium leading-none text-[var(--landing-ink-muted)]">
                  {caption.handle}
                </p> : null}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
      {debugOn ? (
        <div
          data-hall-of-fame-debug=""
          aria-hidden="true"
          className="pointer-events-none absolute top-2 start-2 end-2 rounded-md px-2 py-1 font-mono text-[11px] leading-snug"
          style={{ background: "var(--landing-blue)", color: "#FFFFFF" }}
        >
          {debugText || `status ${status}`}
        </div>
      ) : null}
    </>
  );
}
