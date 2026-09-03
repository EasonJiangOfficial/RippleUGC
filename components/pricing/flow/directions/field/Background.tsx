"use client";

/**
 * ═══ DIRECTION C — THE GENERATIVE FIELD ════════════════════════════════════
 *
 * One particle per video. The answers spawn them and scatter them: 40 videos a
 * month is a sparse drift, 300 is a swarm. It is the most literal of the three
 * directions and the most expensive, and it is the one to drop if any of them
 * has to go.
 *
 * ═══ RAW WebGL2. NO LIBRARY, AND THAT IS A DELIBERATE REFUSAL ══════════════
 * The proposal named OGL (~40KB). A point-sprite field is one vertex shader,
 * one fragment shader and one buffer - about 80 lines - and a dependency added
 * for that would also mean editing package.json and the lockfile, which belong
 * to the integrator on this branch and not to me. So it is written against the
 * platform. Nothing here needs a scene graph.
 *
 * ⛔ PROGRESSIVE ENHANCEMENT, NOT A FEATURE FLAG. No WebGL2 context - an old
 * browser, a blocklisted GPU, a headless runtime, a machine that lost its
 * context - renders the SAME static SVG field the other directions fall back
 * to. The page is never blank and never waiting on a GPU.
 *
 * ⚠️ COST IS BOUNDED BY CONSTRUCTION. `MAX_PARTICLES` is 900 and the buffer is
 * allocated ONCE at that size; the answers change how many are DRAWN, never
 * how much is allocated. All motion is computed in the vertex shader from a
 * single uniform clock, so the per-frame CPU work is one `uniform1f` and one
 * `drawArrays` regardless of the count. There is no per-particle JS loop.
 *
 * ⚠️ IT STOPS WHEN NOBODY IS LOOKING, and it never starts under
 * `prefers-reduced-motion: reduce` - where exactly one frame is drawn, so the
 * composition survives with zero motion.
 *
 * ⚠️ DECORATION. `aria-hidden`, behind everything, drawn in the surface's own
 * hairline value at low alpha, and carrying no information of its own.
 */
import { useEffect, useRef, useState } from "react";

import { FlowBackground } from "../../screens";
import type { FlowBackgroundProps } from "../index";

/** Allocated once, always. See the docblock: the answers change DRAW COUNT. */
const MAX_PARTICLES = 900;

const VERTEX = `#version 300 es
in vec2 seed;          // stable per-particle randomness, [0,1)
uniform float uTime;   // seconds
uniform float uSpeed;  // 0..1, the intensity dial
uniform float uAspect;
out float vFade;
void main() {
  // Three depth bands from the seed, giving three parallax rates: 0.1 / 0.3
  // / 0.7 of the base drift. Same three rates as the other two directions.
  float band = floor(seed.y * 3.0);
  float rate = band == 0.0 ? 0.1 : (band == 1.0 ? 0.3 : 0.7);
  float drift = fract(seed.x + uTime * 0.02 * rate * (0.4 + uSpeed));
  float x = drift * 2.0 - 1.0;
  // A slow vertical sway so the field is not a set of straight tracks.
  float y = (fract(seed.y * 7.31) * 2.0 - 1.0)
          + sin(uTime * 0.35 * rate + seed.x * 6.2831) * 0.04;
  gl_Position = vec4(x, y, 0.0, 1.0);
  gl_PointSize = (1.0 + rate * 2.5) * uAspect;
  // Nearer band, brighter. Edges fade so nothing pops in at the boundary.
  vFade = (0.35 + rate * 0.65) * smoothstep(0.0, 0.08, drift)
        * (1.0 - smoothstep(0.92, 1.0, drift));
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in float vFade;
uniform vec3 uInk;
uniform float uAlpha;
out vec4 outColor;
void main() {
  // Round points, softened at the rim: a square particle reads as a bug.
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d);
  float a = (1.0 - smoothstep(0.35, 0.5, r)) * vFade * uAlpha;
  outColor = vec4(uInk, a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function FieldBackground({ intensity, boosting }: FlowBackgroundProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const dials = useRef({ intensity, boosting });
  dials.current = { intensity, boosting };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      // The field is redrawn every frame, so there is nothing to preserve and
      // asking for it costs a copy.
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    });
    if (!gl) {
      setUnsupported(true);
      return;
    }

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    const program = vs && fs ? gl.createProgram() : null;
    if (!vs || !fs || !program) {
      setUnsupported(true);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setUnsupported(true);
      return;
    }
    gl.useProgram(program);

    // Deterministic seeds. ⛔ NOT Math.random(): a field that is different on
    // every mount cannot be screenshot-compared, and a random value produced
    // during render is a hydration mismatch waiting to happen.
    const seeds = new Float32Array(MAX_PARTICLES * 2);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      seeds[i * 2] = ((i * 9301 + 49297) % 233280) / 233280;
      seeds[i * 2 + 1] = ((i * 4177 + 12345) % 65536) / 65536;
    }
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "seed");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const uTime = gl.getUniformLocation(program, "uTime");
    const uSpeed = gl.getUniformLocation(program, "uSpeed");
    const uAspect = gl.getUniformLocation(program, "uAspect");
    const uInk = gl.getUniformLocation(program, "uInk");
    const uAlpha = gl.getUniformLocation(program, "uAlpha");

    /*
     * The one accent, READ FROM THE STYLESHEET.
     *
     * ⛔ NO HEX FALLBACK — `__tests__/design/no-hardcoded-palette.test.ts`
     * bans naming the lifted Klein outside `--loud-link`, because a copy here
     * is a token that can silently stop tracking. An unresolvable token falls
     * back to white, a neutral rather than a second palette entry.
     */
    const accent = getComputedStyle(canvas)
      .getPropertyValue("--loud-link")
      .trim();
    const hex = accent.replace("#", "");
    const rgb =
      hex.length === 6
        ? [
            parseInt(hex.slice(0, 2), 16) / 255,
            parseInt(hex.slice(2, 4), 16) / 255,
            parseInt(hex.slice(4, 6), 16) / 255,
          ]
        : [1, 1, 1];

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let raf = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(uAspect, dpr);
    };

    const draw = (time: number) => {
      const { intensity: i, boosting: b } = dials.current;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uTime, time / 1000);
      gl.uniform1f(uSpeed, i);
      // White particles at rest; the accent once boosting is in the mix, so
      // the field changes character with the answer rather than only density.
      gl.uniform3f(uInk, b > 0 ? rgb[0] : 1, b > 0 ? rgb[1] : 1, b > 0 ? rgb[2] : 1);
      gl.uniform1f(uAlpha, 0.16 + b * 0.1);
      const count = Math.max(40, Math.round(MAX_PARTICLES * i));
      gl.drawArrays(gl.POINTS, 0, Math.min(MAX_PARTICLES, count));
    };

    const tick = (time: number) => {
      draw(time);
      raf = requestAnimationFrame(tick);
    };

    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    resize();
    if (reduce) {
      draw(0);
    } else {
      canvas.style.willChange = "transform";
      raf = requestAnimationFrame(tick);
    }

    const onResize = () => {
      resize();
      if (reduce) draw(0);
    };
    const onVisibility = () => {
      if (reduce) return;
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(tick);
    };
    // A lost context is not a crash: fall back to the static field rather than
    // leaving an empty canvas behind the questions.
    const onLost = (event: Event) => {
      event.preventDefault();
      cancelAnimationFrame(raf);
      setUnsupported(true);
    };

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    canvas.addEventListener("webglcontextlost", onLost);
    return () => {
      cancelAnimationFrame(raf);
      canvas.style.willChange = "";
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(buffer);
    };
  }, []);

  if (unsupported) {
    return <FlowBackground intensity={intensity} />;
  }

  return (
    <div
      data-flow-field="field"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <canvas ref={ref} className="h-full w-full" />
    </div>
  );
}
