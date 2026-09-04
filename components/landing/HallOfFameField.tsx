"use client";

/**
 * THE HALL OF FAME FIELD — 7,000 particles that keep becoming a different
 * creator.
 *
 * Owner, 2026-09-03: *"a particle field that arranges all the particles to
 * match the images, the 18 images, and then it rearranges itself in random
 * orders ... the particles should match the shape of the images. I don't want
 * it to really use the images."*
 *
 * The photos never load: `scripts/build-hall-of-fame-points.mts` sampled each
 * card into exactly 7,000 points (x, y, ink) once, and that 630 KB file is all
 * the browser sees. Every point owns one vertex; a card change is a morph
 * between two attribute buffers (`aFrom` → `aTo`), eased per point with a
 * stagger and a sideways bulge in the vertex shader, so the CPU does nothing
 * per frame but set one uniform. Klein-blue ink on white; the point's ink
 * value is its alpha, which is how tone — a cheek, a hood — reads.
 *
 * Holds a card `HOLD_MS`, morphs over `MORPH_MS`, picks the next from a
 * shuffled bag (`cardOrder`) so all 18 show before any repeat. Pointer
 * proximity pushes points aside in the shader (no re-simulation). Off screen
 * it stops drawing; reduced motion holds the first card and never morphs;
 * without WebGL2 it renders nothing but the CSS dot grid the parent paints.
 */

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";

import { cardOrder } from "./hall-of-fame-order";

const POINTS_URL = "/landing/hall-of-fame/points.bin";
const MANIFEST_URL = "/landing/hall-of-fame/manifest.json";
const HOLD_MS = 3500;
const MORPH_MS = 1700;
/** Share of the morph window over which points start (the stagger). */
const SPREAD = 0.45;
/** International Klein Blue, `--landing-blue`, as 0..1 RGB. */
const INK: [number, number, number] = [0 / 255, 47 / 255, 167 / 255];

const VERT = /* glsl */ `#version 300 es
precision highp float;
in vec2 aFrom;
in vec2 aTo;
in float aInk;
in vec2 aRnd; // x: stagger 0..1, y: bulge -1..1
uniform float uT;        // morph progress 0..1
uniform float uSpread;
uniform vec2 uFit;       // card-space → NDC scale (x, y)
uniform vec2 uMouse;     // card space, isotropic units (x scaled by aspect)
uniform float uMouseOn;
uniform float uAspect;   // card width / height
uniform float uSize;     // px
uniform float uDpr;
out float vInk;
void main() {
  float e = clamp((uT - aRnd.x * uSpread) / (1.0 - uSpread), 0.0, 1.0);
  e = e * e * (3.0 - 2.0 * e);
  vec2 d = aTo - aFrom;
  vec2 n = vec2(-d.y, d.x);
  vec2 p = mix(aFrom, aTo, e) + n * sin(3.14159 * e) * aRnd.y * 0.18;
  // Repel from the pointer, measured in isotropic card units.
  vec2 iso = vec2(p.x * uAspect, p.y);
  vec2 away = iso - uMouse;
  float dist = length(away);
  float r = 0.16;
  if (uMouseOn > 0.5 && dist < r && dist > 0.0001) {
    iso += normalize(away) * (r - dist) * 0.55;
    p = vec2(iso.x / uAspect, iso.y);
  }
  vec2 ndc = vec2((p.x - 0.5) * 2.0 * uFit.x, (0.5 - p.y) * 2.0 * uFit.y);
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = uSize * uDpr * (0.8 + 0.4 * aInk);
  vInk = aInk;
}`;

const FRAG = /* glsl */ `#version 300 es
precision mediump float;
in float vInk;
uniform vec3 uColor;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float a = 1.0 - smoothstep(0.35, 0.5, length(c));
  float alpha = a * (0.28 + 0.72 * vInk);
  outColor = vec4(uColor * alpha, alpha);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.warn("[hall-of-fame] shader did not compile", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

type Points = { images: number; points: number; aspect: number; data: DataView };

async function loadPoints(): Promise<Points | null> {
  try {
    const [m, b] = await Promise.all([fetch(MANIFEST_URL), fetch(POINTS_URL)]);
    if (!m.ok || !b.ok) return null;
    const manifest = (await m.json()) as { images: number; points: number; aspect: number };
    const buf = await b.arrayBuffer();
    if (buf.byteLength !== manifest.images * manifest.points * 5) return null;
    return { ...manifest, data: new DataView(buf) };
  } catch {
    return null;
  }
}

/** Card `k` as float positions (x, y in 0..1) and ink (0..1). */
function cardArrays(p: Points, k: number) {
  const pos = new Float32Array(p.points * 2);
  const ink = new Float32Array(p.points);
  for (let i = 0; i < p.points; i++) {
    const o = (k * p.points + i) * 5;
    pos[i * 2] = p.data.getUint16(o, true) / 65535;
    pos[i * 2 + 1] = p.data.getUint16(o + 2, true) / 65535;
    ink[i] = p.data.getUint8(o + 4) / 255;
  }
  return { pos, ink };
}

export default function HallOfFameField({ label }: { label: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prefersReduced = useReducedMotion();
  const [ready, setReady] = useState(false);

  // `useReducedMotion` is null on the first client render and the real
  // answer one render later. Depending on it re-ran this effect, and the
  // cleanup of the first run LOST the WebGL context that the second run then
  // tried to reuse — a canvas that never became ready at 1440 (measured). So
  // the effect waits for the real answer and runs exactly once.
  const reduced = prefersReduced ?? false;
  const settled = prefersReduced !== null;
  useEffect(() => {
    if (!settled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) return;
    let disposed = false;
    let raf = 0;
    let visible = true;
    let mouse = { x: 0, y: 0, on: 0 };

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = vs && fs ? gl.createProgram() : null;
    if (!prog || !vs || !fs) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uT = u("uT");
    const uFit = u("uFit");
    const uMouse = u("uMouse");
    const uMouseOn = u("uMouseOn");
    const uAspect = u("uAspect");
    const uSize = u("uSize");
    const uDpr = u("uDpr");
    gl.uniform1f(u("uSpread"), SPREAD);
    gl.uniform3f(u("uColor"), INK[0], INK[1], INK[2]);

    const bufFrom = gl.createBuffer();
    const bufTo = gl.createBuffer();
    const bufInkFrom = gl.createBuffer();
    const bufInkTo = gl.createBuffer();
    const bufRnd = gl.createBuffer();
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const attr = (name: string, buf: WebGLBuffer | null, size: number) => {
      const loc = gl.getAttribLocation(prog, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };

    let count = 0;
    let aspect = 0.5628;
    let dpr = 1;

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
      gl.uniform1f(uAspect, aspect);
      gl.uniform1f(uDpr, dpr);
      gl.uniform1f(uSize, 2.4);
    };

    // ── The timeline ─────────────────────────────────────────────────────
    let phase: "hold" | "morph" = "hold";
    let phaseStart = 0;
    let t = 0;
    let order: Generator<number> | null = null;
    let points: Points | null = null;

    const setTo = (k: number) => {
      if (!points) return;
      const { pos, ink } = cardArrays(points, k);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufTo);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufInkTo);
      gl.bufferData(gl.ARRAY_BUFFER, ink, gl.DYNAMIC_DRAW);
    };
    /** The current target becomes the source of the next morph. */
    const promote = () => {
      if (!points) return;
      const bytes = points.points * 2 * 4;
      gl.bindBuffer(gl.COPY_READ_BUFFER, bufTo);
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, bufFrom);
      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, bytes);
      gl.bindBuffer(gl.COPY_READ_BUFFER, bufInkTo);
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, bufInkFrom);
      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, points.points * 4);
    };

    const draw = (now: number) => {
      raf = 0;
      if (disposed || !visible || !points) return;
      if (!reduced) {
        const el = now - phaseStart;
        if (phase === "hold" && el >= HOLD_MS) {
          promote();
          setTo(order!.next().value);
          phase = "morph";
          phaseStart = now;
          t = 0;
        } else if (phase === "morph") {
          t = Math.min(1, el / MORPH_MS);
          if (t >= 1) {
            phase = "hold";
            phaseStart = now;
          }
        }
      }
      gl.uniform1f(uT, phase === "morph" ? t : 1);
      gl.uniform2f(uMouse, mouse.x, mouse.y);
      gl.uniform1f(uMouseOn, mouse.on);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, count);
      raf = requestAnimationFrame(draw);
    };
    const kick = () => {
      if (!raf && visible && !disposed) raf = requestAnimationFrame(draw);
    };

    void loadPoints().then((p) => {
      if (disposed || !p) return;
      points = p;
      count = p.points;
      aspect = p.aspect;
      order = cardOrder(p.images, Math.random);
      const first = order.next().value;
      const { pos, ink } = cardArrays(p, first);
      // Start scattered: every point flies in from a random spot.
      const scatter = new Float32Array(pos.length);
      const rnd = new Float32Array(p.points * 2);
      for (let i = 0; i < p.points; i++) {
        scatter[i * 2] = Math.random();
        scatter[i * 2 + 1] = Math.random();
        rnd[i * 2] = Math.random();
        rnd[i * 2 + 1] = Math.random() * 2 - 1;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, bufFrom);
      gl.bufferData(gl.ARRAY_BUFFER, reduced ? pos : scatter, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufInkFrom);
      gl.bufferData(gl.ARRAY_BUFFER, ink, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufTo);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufInkTo);
      gl.bufferData(gl.ARRAY_BUFFER, ink, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufRnd);
      gl.bufferData(gl.ARRAY_BUFFER, rnd, gl.STATIC_DRAW);
      attr("aFrom", bufFrom, 2);
      attr("aTo", bufTo, 2);
      attr("aInk", bufInkTo, 1);
      attr("aRnd", bufRnd, 2);
      resize();
      phase = reduced ? "hold" : "morph";
      phaseStart = performance.now();
      t = 0;
      setReady(true);
      kick();
    });

    const ro = new ResizeObserver(() => {
      resize();
      kick();
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) {
        // Do not count the time spent off screen as a hold.
        phaseStart = performance.now() - (phase === "morph" ? t * MORPH_MS : 0);
        kick();
      }
    });
    io.observe(canvas);

    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      // Card space: the card fills the height, centred horizontally.
      const cardWpx = r.height * aspect;
      const x0 = r.left + (r.width - cardWpx) / 2;
      const cx = (e.clientX - x0) / cardWpx;
      const cy = (e.clientY - r.top) / r.height;
      mouse = { x: cx * aspect, y: cy, on: 1 };
      kick();
    };
    const onLeave = () => {
      mouse = { ...mouse, on: 0 };
      kick();
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    const onLost = (e: Event) => {
      e.preventDefault();
      disposed = true;
      setReady(false);
    };
    canvas.addEventListener("webglcontextlost", onLost);

    return () => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("webglcontextlost", onLost);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      for (const b of [bufFrom, bufTo, bufInkFrom, bufInkTo, bufRnd]) gl.deleteBuffer(b);
      gl.deleteVertexArray(vao);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when `settled`; `reduced` is read at that moment on purpose
  }, [settled]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label}
      data-hall-of-fame-field={ready ? "live" : "loading"}
      className="block h-full w-full transition-opacity duration-700"
      style={{ opacity: ready ? 1 : 0 }}
    />
  );
}
