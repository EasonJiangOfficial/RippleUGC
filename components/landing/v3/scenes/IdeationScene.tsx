"use client";

/**
 * Shots 13–14 as ONE continuous pinned scene: the swim toward the light, the
 * whiteout, and the Ideation feature beat that comes out of it.
 *
 * Two beats, one canvas, no seam between them — same reasoning as HeroDive.
 * The whiteout IS the cut, so it cannot be a section boundary: a boundary
 * would put a hard edge exactly where the film is supposed to bleach through.
 *
 * Beats, in stage progress:
 *   0.00–0.42  the swim   we sink; a YELLOW light grows out of the blue
 *   0.34–0.47  whiteout   the light swallows the frame
 *   0.47–0.82  ideation   white world; a ribbon of videos rides a sine wave
 *   0.82–0.97  handoff    the white resolves back to the page ground
 *
 * The colour event of this beat is warm-against-cool. The ocean palette comes
 * from the SHARED water shader (engine/water-glsl.ts) so this is the same body
 * of water as every other scene; the only new colour in the whole shot is the
 * yellow. Nothing else here is allowed to be warm.
 */

import { useEffect, useRef, useState } from "react";
import { WATER_GLSL } from "../engine/water-glsl";
import { createFullscreenScene } from "../engine/gl";
import { useStageProgress } from "../engine/ScrollStage";

/**
 * ── THE ONE PLACE THE VIDEO CARDS LIVE ─────────────────────────────────────
 *
 * PLACEHOLDERS. The owner supplies real stills later; swapping them in is a
 * one-file change and touches nothing else:
 *
 *   1. drop the images in `public/landing/v3/ideation/`
 *   2. set `src` on each entry below (e.g. "/landing/v3/ideation/hook.webp")
 *   3. done — the card renders the image instead of the placeholder swatch
 *
 * Order is left-to-right along the wave. Adding or removing entries is safe;
 * the ribbon's spacing and travel are derived from `IDEATION_CARDS.length`.
 */
export interface IdeationCard {
  /** Shown under the thumb, and used as the image's alt text. */
  label: string;
  /** Real still once it exists. `null` renders the labelled placeholder. */
  src: string | null;
  /** Placeholder tint only — ignored once `src` is set. */
  tint: string;
}

export const IDEATION_CARDS: IdeationCard[] = [
  { label: "POV hook", src: null, tint: "#12405c" },
  { label: "Unboxing", src: null, tint: "#0e3550" },
  { label: "Green screen", src: null, tint: "#164b63" },
  { label: "Day in the life", src: null, tint: "#0b2c46" },
  { label: "Street interview", src: null, tint: "#155570" },
  { label: "Before / after", src: null, tint: "#0e3a55" },
  { label: "Talking head", src: null, tint: "#123f5e" },
  { label: "Product demo", src: null, tint: "#0a2740" },
  { label: "Trend remix", src: null, tint: "#17506a" },
];

/** Beat boundaries, shared by the shader and the DOM so they cannot drift. */
const WAVE_IN = 0.47;
const WAVE_OUT = 0.86;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec2  uScale;
uniform float uTime;
uniform float uProgress;

${WATER_GLSL}

float phase(float p, float a, float b) {
  return smoothstep(a, b, p);
}

void main() {
  float p = uProgress;
  vec2 sp = vUv * uScale;

  // ── The swim ───────────────────────────────────────────────────────────
  // SUBTRACT from uv.y, same as HeroDive: underwater() reads y=1 as just below
  // the surface, so adding would climb toward the light and the descent would
  // get brighter on its own — which would steal the yellow light's whole job.
  // 0.55 and not 0.90: sinking a full screen-height leaves the frame at ABYSS
  // by the time the light is big, and a black background kills the warm/cool
  // contrast this whole shot exists for. We sink far enough to feel it and keep
  // the blue to push the yellow against.
  float dive = phase(p, 0.0, 0.42);
  vec2 deepUv = vec2(vUv.x, vUv.y - dive * 0.55);
  vec3 col = underwater(deepUv, sp - vec2(0.0, dive * 0.55) * uScale, uTime);

  // ── The light ──────────────────────────────────────────────────────────
  // Sits ABOVE centre so reaching it reads as ascending toward something
  // rather than falling into it.
  const vec3 WARM = vec3(1.000, 0.760, 0.290);
  const vec3 HOT  = vec3(1.000, 0.930, 0.720);

  float lp = phase(p, 0.02, 0.44);
  vec2 lightC = vec2(0.5, 0.60) * uScale;
  float ld = length(sp - lightC);

  // ⚠️ Both smoothstep edges must stay distinct. coreR is never 0, so the
  // pair can never collapse into the undefined smoothstep(x, x, ...) that
  // returns 1.0 everywhere and floods the screen.
  float coreR = mix(0.010, 0.70, lp * lp);
  float core = smoothstep(coreR, 0.0, ld);
  // The falloff opens up as the light nears, so by the end the warm haze has
  // flooded the corners too. This matters: a mix() to white from a near-black
  // frame passes through GREY, which reads as fog, not as a light. The frame
  // has to be BLEACHED by the light itself before the final mix touches it.
  float glow = exp(-ld * mix(52.0, 0.7, lp * lp));

  // Late warm bleach of the water ITSELF. Without it the corners stay dark
  // blue under a gold wash and come out olive — the one genuinely ugly colour
  // this shot can produce. Starts at 0.30 so the blue survives the whole time
  // the contrast is doing its job.
  col = mix(col, WARM * 0.70, phase(p, 0.30, 0.44) * 0.85);

  col += WARM * glow * (0.30 + 3.00 * lp * lp);
  // ADDITIVE, not a mix toward HOT: mixing pastes a flat disc that is dimmer
  // than the bloom around it, so the middle of the light reads as a hole.
  col += HOT * core * (0.25 + 0.95 * lp);

  // ── Whiteout ───────────────────────────────────────────────────────────
  col = mix(col, vec3(1.0), phase(p, 0.38, ${WAVE_IN.toFixed(3)}));

  // ── Resolve to the PAGE GROUND ─────────────────────────────────────────
  // Hard rule for every stage: the last frame must be #04141f or the handoff
  // to whatever follows shows as a horizontal step.
  const vec3 GROUND = vec3(0.0157, 0.0784, 0.1216);
  col = mix(col, GROUND, phase(p, 0.86, 0.94));

  outColor = vec4(col, 1.0);
}`;

/** Slow in the middle so the copy is readable while the ribbon is on screen. */
function travelEase(q: number) {
  const s = (x: number, a: number, b: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  // The plateau runs 0.35..0.80 of the beat: the ribbon must still be filling
  // the frame while the copy is readable, and only leave as the copy fades.
  return 0.5 * s(q, 0, 0.35) + 0.5 * s(q, 0.8, 1);
}

export default function IdeationScene() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ribbonRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [failed, setFailed] = useState(false);
  const { progressRef, subscribe } = useStageProgress();

  // ── The wave ─────────────────────────────────────────────────────────────
  // Laid out per frame off the stage's progress ref, never React state: this
  // moves nine elements at 60fps and must not re-render the tree to do it.
  useEffect(() => {
    const ribbon = ribbonRef.current;
    const copy = copyRef.current;
    if (!ribbon || !copy) return;

    let w = 0;

    const layout = (p: number) => {
      if (w === 0) return;

      // Fully gone BEFORE the ground mix starts at 0.86 — dark copy left over a
      // darkening background is unreadable for the frames they overlap.
      const visible = Math.min(
        Math.max(0, (p - (WAVE_IN + 0.02)) / 0.08),
        Math.max(0, (WAVE_OUT - p) / 0.05),
        1,
      );
      ribbon.style.opacity = String(visible);
      copy.style.opacity = String(visible);
      copy.style.transform = `translateY(${(1 - visible) * 22}px)`;
      copy.style.pointerEvents = visible > 0.6 ? "" : "none";
      if (visible <= 0) return;

      // A phone is not a small desktop here. At 390px the desktop numbers put
      // roughly four cards inside one wave cycle, so the ribbon folds into a
      // zigzag and the cards overlap each other. Narrow screens get bigger
      // cards and a LONGER wave — under one cycle across the viewport.
      const narrow = w < 640;
      const cardW = Math.min(Math.max(w * (narrow ? 0.19 : 0.088), 62), 128);
      const spacing = cardW * 1.42;
      const n = IDEATION_CARDS.length;
      const amp = Math.min(w * (narrow ? 0.11 : 0.07), 84);
      const k = (Math.PI * 2 * (narrow ? 0.9 : 1.9)) / Math.max(w, 1);

      const q = Math.min(1, Math.max(0, (p - WAVE_IN) / (WAVE_OUT - WAVE_IN)));
      const span = w + n * spacing + cardW;
      const head = -n * spacing + travelEase(q) * span;

      for (let i = 0; i < n; i++) {
        const el = cardRefs.current[i];
        if (!el) continue;
        const x = head + i * spacing;
        const y = amp * Math.sin(x * k + 0.6);
        // Tilt along the tangent so the ribbon banks instead of sliding flat.
        const tilt = (Math.atan(amp * k * Math.cos(x * k + 0.6)) * 180) / Math.PI;
        el.style.width = `${cardW}px`;
        el.style.height = `${cardW * (16 / 9)}px`;
        el.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg)`;
      }
    };

    const measure = () => {
      w = ribbon.getBoundingClientRect().width;
      layout(progressRef.current);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ribbon);
    const unsub = subscribe(layout);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [progressRef, subscribe]);

  // ── The canvas ───────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const scene = createFullscreenScene(canvas, FRAG);
    if (!scene) {
      setFailed(true);
      return;
    }

    const { gl } = scene;
    const uScale = scene.uniform("uScale");
    const uTime = scene.uniform("uTime");
    const uProgress = scene.uniform("uProgress");

    let visible = true;
    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0 },
    );
    io.observe(canvas);

    const ro = new ResizeObserver(() => scene.resize());
    ro.observe(canvas);

    let raf = 0;
    const start = performance.now();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible) return;
      const [w, h] = scene.resize();
      gl.useProgram(scene.program);
      // Square cells, so the light stays a circle instead of an ellipse.
      gl.uniform2f(uScale, w >= h ? w / h : 1, h > w ? h / w : 1);
      gl.uniform1f(uTime, reduced ? 0 : (now - start) / 1000);
      gl.uniform1f(uProgress, progressRef.current);
      scene.draw();
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      scene.dispose();
    };
  }, [progressRef]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-[#04141f]">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        aria-hidden="true"
      />
      {failed && (
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(70% 50% at 50% 40%, #ffd166 0%, #0e3d52 38%, #04141f 100%)",
          }}
          aria-hidden="true"
        />
      )}

      {/* The wave. Its box is the top slab of the stage; the copy sits under. */}
      <div
        ref={ribbonRef}
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[52%] will-change-[opacity]"
        aria-hidden="true"
      >
        <div className="absolute left-0 top-1/2 h-0 w-full">
          {IDEATION_CARDS.map((card, i) => (
            <div
              key={card.label}
              ref={(el) => {
                cardRefs.current[i] = el;
              }}
              className="absolute left-0 top-0 -translate-y-1/2 overflow-hidden rounded-lg shadow-[0_18px_40px_-18px_rgba(4,20,31,0.55)] ring-1 ring-[#04141f]/10 will-change-transform"
              style={{ background: card.tint }}
            >
              {card.src ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={card.src}
                  alt={card.label}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col justify-end p-2">
                  <span className="text-[9px] font-medium uppercase leading-tight tracking-[0.08em] text-white/85">
                    {card.label}
                  </span>
                  <span className="mt-0.5 text-[7px] uppercase tracking-[0.18em] text-white/40">
                    placeholder
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div
        ref={copyRef}
        className="absolute inset-x-0 bottom-0 z-10 flex h-[48%] flex-col items-center justify-center px-6 text-center will-change-[opacity,transform] sm:px-10 lg:px-16"
        style={{ opacity: 0 }}
      >
        <p className="font-mono text-[11px] uppercase tracking-[0.34em] text-[#04141f]/45">
          Feature 3
        </p>
        <h2 className="mt-3 text-[clamp(2rem,5vw,3.75rem)] font-light leading-[1.05] tracking-[-0.02em] text-[#04141f]">
          Ripple <span className="font-medium">Ideation</span>
        </h2>
        <p className="mt-5 max-w-2xl text-[clamp(0.95rem,1.35vw,1.15rem)] font-light leading-relaxed text-[#04141f]/70">
          Wanna stop doomscrolling to find ideas? Ripple has a library of viral
          ugc formats, videos, and creators that refreshes everyday with auto
          generated scripts, making it easy to find viral videos in your ugc
          deal, niche, or test different formats.
        </p>
      </div>
    </div>
  );
}
