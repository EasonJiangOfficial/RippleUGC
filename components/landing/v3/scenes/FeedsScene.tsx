"use client";

/**
 * SHOT 6 — three feeds and a five-minute timer, underwater.
 *
 * The villain of the page. Three phone-shaped feeds hang in the water and
 * scroll BECAUSE the visitor scrolls, while a 5:00 clock drains to 0:00 over
 * the same distance. Nobody is told what it means; they watch five minutes of
 * their life go into three rectangles and then everything goes dark.
 *
 * Structure:
 *   - ONE fullscreen shader behind everything (the shared underwater(), so this
 *     is the same ocean as the hero — never re-write the water here).
 *   - The feeds and the clock are real DOM on top, written to directly from the
 *     stage's progress ref. No React state per frame.
 *
 * Beats, in stage progress:
 *   0.00–0.06  the ground colour the previous stage ended on opens into water
 *   0.02–0.86  the feeds scroll, the clock drains, the light drains with it
 *   0.86–0.96  the DOM fades out
 *   0.90–1.00  the shader resolves to the page ground, so the handoff has no seam
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { createFullscreenScene } from "../engine/gl";
import { WATER_GLSL } from "../engine/water-glsl";
import { useStageProgress } from "../engine/ScrollStage";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";

/* ────────────────────────────────────────────────────────────────────────────
 * SWAPPING IN THE REAL SCREEN RECORDINGS
 *
 * Drop the owner's recordings in `public/landing/v3/` and put their paths here.
 * That is the ENTIRE change — a phone with a path plays the recording full
 * bleed instead of the placeholder cards, and the placeholder chips disappear
 * with them. Portrait clips (9:19.5-ish), muted, loopable.
 * ──────────────────────────────────────────────────────────────────────────── */
const FEED_RECORDINGS: Record<Platform, string | null> = {
  tiktok: null,
  instagram: null,
  youtube: null,
};

type Platform = "tiktok" | "instagram" | "youtube";

interface Feed {
  id: Platform;
  handle: string;
  Icon: (props: { className?: string }) => ReactElement;
  /** Tint of the placeholder media blocks. */
  tint: string;
  /** How fast this feed runs relative to the scroll. Slight spread stops the
   *  three columns from moving as one rigid slab. */
  rate: number;
  /** Vertical offset in the row, for a composition that is not a flat line. */
  lift: string;
  /** Rotation about Y — the outer two angle in toward the viewer. */
  turn: number;
}

const FEEDS: Feed[] = [
  {
    id: "tiktok",
    handle: "@foryou",
    Icon: TikTokIcon,
    tint: "linear-gradient(150deg,#1c3f52 0%,#0b2331 55%,#12313f 100%)",
    rate: 1.0,
    lift: "translateY(10px)",
    turn: 13,
  },
  {
    id: "instagram",
    handle: "reels",
    Icon: InstagramIcon,
    tint: "linear-gradient(150deg,#2a3350 0%,#111f30 55%,#1a2b3d 100%)",
    rate: 0.88,
    lift: "translateY(-18px)",
    turn: 0,
  },
  {
    id: "youtube",
    handle: "Shorts",
    Icon: YouTubeIcon,
    tint: "linear-gradient(150deg,#3a2530 0%,#1b1622 55%,#241d2c 100%)",
    rate: 1.13,
    lift: "translateY(4px)",
    turn: -13,
  },
];

/** Cards per feed. The track is CARDS/… tall and slides by a percentage of
 *  itself, so nothing here needs measuring at runtime. */
const CARDS = 6;
/** Track height as a multiple of the phone screen. */
const TRACK = 4;
/** Travel, as a percentage of the TRACK, that puts the last card at the bottom. */
const TRAVEL = ((TRACK - 1) / TRACK) * 100;

const SECONDS = 300;
/** The clock runs between these two progress marks. */
const CLOCK_FROM = 0.06;
const CLOCK_TO = 0.86;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec2  uScale;
uniform float uTime;
uniform float uProgress;

${WATER_GLSL}

void main() {
  float p = uProgress;
  vec2 sp = vUv * uScale;

  // We arrive already deep — the previous stage sank us — and keep sinking,
  // slowly, for the whole shot. SUBTRACT from y: underwater() reads y=1 as
  // just below the surface.
  //
  // ⚠️ Do NOT start this at the 0.85 the previous stage ended on. Past ~0.8 the
  // whole frame is clamped into ABYSS and the "ocean" renders as flat black:
  // no gradient, no shafts, no motes, and the phones then float in a void
  // rather than in water. Starting shallower keeps a lit top to the frame and
  // lets the light genuinely drain across the shot; the fade from GROUND below
  // is what hides the seam, not the depth.
  float sink = 0.28 + p * 0.45;
  vec2 uv = vec2(vUv.x, vUv.y - sink);
  vec3 col = underwater(uv, sp - vec2(0.0, sink) * uScale, uTime);

  // The light drains as the clock does. Not a fade to black — the water keeps
  // its colour, it just stops being lit.
  col *= mix(1.0, 0.52, smoothstep(0.12, ${CLOCK_TO.toFixed(2)}, p));

  // Both ends of the stage sit on the page ground, so neither seam is visible
  // whatever is placed before or after this scene.
  const vec3 GROUND = vec3(0.0157, 0.0784, 0.1216);
  col = mix(GROUND, col, smoothstep(0.0, 0.08, p));
  col = mix(col, GROUND, smoothstep(0.90, 1.0, p));

  outColor = vec4(col, 1.0);
}`;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function formatClock(seconds: number) {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

export default function FeedsScene() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const clockRef = useRef<HTMLDivElement>(null);
  const clockWrapRef = useRef<HTMLDivElement>(null);
  const drainRef = useRef<HTMLDivElement>(null);
  const vignetteRef = useRef<HTMLDivElement>(null);
  const trackRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [failed, setFailed] = useState(false);
  const [reduced, setReduced] = useState(false);
  const { progressRef, subscribe } = useStageProgress();

  useEffect(() => {
    setReduced(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);

  // Everything DOM-side is written straight from progress — this runs on every
  // frame the stage moved, in both directions, and holds no state of its own,
  // so scrubbing backwards is simply the same function at a smaller p.
  useEffect(() => {
    const apply = (p: number) => {
      const t = clamp01((p - CLOCK_FROM) / (CLOCK_TO - CLOCK_FROM));

      for (let i = 0; i < FEEDS.length; i++) {
        const el = trackRefs.current[i];
        if (!el) continue;
        const y = Math.min(TRAVEL, t * TRAVEL * FEEDS[i].rate);
        el.style.transform = `translate3d(0, ${-y}%, 0)`;
      }

      const secs = SECONDS * (1 - t);
      const clock = clockRef.current;
      if (clock) {
        clock.textContent = formatClock(secs);
        // Red bleeds in over the last minute and the glow grows with it.
        const urgency = clamp01((60 - secs) / 60);
        const g = Math.round(255 - 165 * urgency);
        const b = Math.round(255 - 178 * urgency);
        clock.style.color = `rgb(255, ${g}, ${b})`;
        clock.style.textShadow = `0 0 ${18 + 46 * urgency}px rgba(255,90,77,${(
          0.10 + 0.5 * urgency
        ).toFixed(3)})`;
        if (vignetteRef.current) {
          vignetteRef.current.style.opacity = String(0.25 + 0.6 * urgency);
        }
      }
      // A kick on each whole second. Driven by scroll, not by a timer, so it
      // is still honest under prefers-reduced-motion.
      const wrap = clockWrapRef.current;
      if (wrap) {
        const tick = Math.pow(1 - (secs - Math.floor(secs)), 9);
        wrap.style.transform = `scale(${(1 + 0.04 * tick).toFixed(4)})`;
      }
      if (drainRef.current) {
        drainRef.current.style.transform = `scaleX(${(1 - t).toFixed(4)})`;
      }
      if (rootRef.current) {
        rootRef.current.style.opacity = String(
          clamp01(p / 0.06) * (1 - clamp01((p - 0.86) / 0.10)),
        );
      }
    };

    apply(progressRef.current);
    return subscribe(apply);
  }, [progressRef, subscribe]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const noMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const scene = createFullscreenScene(canvas, FRAG);
    if (!scene) {
      setFailed(true);
      return;
    }
    const { gl } = scene;
    const uScale = scene.uniform("uScale");
    const uTime = scene.uniform("uTime");
    const uProgress = scene.uniform("uProgress");

    scene.resize();
    const ro = new ResizeObserver(() => scene.resize());
    ro.observe(canvas);

    let visible = true;
    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0 },
    );
    io.observe(canvas);

    const start = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible) return;
      const w = canvas.width;
      const h = canvas.height;
      // Square cells, or the wave texture and the motes come out stretched.
      gl.uniform2f(
        uScale,
        w >= h ? w / Math.max(h, 1) : 1,
        h > w ? h / Math.max(w, 1) : 1,
      );
      gl.uniform1f(uTime, noMotion ? 0 : (now - start) / 1000);
      gl.uniform1f(uProgress, progressRef.current);
      scene.draw();
    };
    // useProgram happens inside draw(); set uniforms after it is current.
    gl.useProgram(scene.program);
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      scene.dispose();
    };
  }, [progressRef]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-[#04141f]">
      {/* Slightly out of focus and over-scaled: the water is the room, not the
          subject, and the brief wants this stretch glassy. Scaling past the
          box keeps the blur from feathering the screen edges. */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full scale-[1.06] blur-[2px]"
        aria-hidden="true"
      />
      {failed && (
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(120% 90% at 50% 0%, #0b3145 0%, #062133 50%, #04141f 100%)",
          }}
          aria-hidden="true"
        />
      )}

      <div
        ref={vignetteRef}
        className="pointer-events-none absolute inset-0"
        style={{
          opacity: 0.25,
          background:
            "radial-gradient(75% 60% at 50% 48%, rgba(0,0,0,0) 40%, rgba(2,8,14,0.85) 100%)",
        }}
        aria-hidden="true"
      />

      <div
        ref={rootRef}
        className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-6 px-3 will-change-[opacity] sm:gap-10 sm:px-8"
        style={{ opacity: 0 }}
      >
        <p className="sr-only">
          Three social feeds scroll while a five minute timer counts down to
          zero.
        </p>

        {/* The clock. Deliberately not a UI counter: no label, no box, no
            border — just numerals hanging in the water, big enough to be the
            first thing read. */}
        <div className="flex flex-col items-center">
          <div ref={clockWrapRef} className="will-change-transform">
            <div
              ref={clockRef}
              className="font-mono text-[clamp(3.25rem,9vw,7rem)] font-extralight leading-none tracking-[-0.05em] tabular-nums text-white"
              style={{ textShadow: "0 0 18px rgba(255,90,77,0.10)" }}
            >
              5:00
            </div>
          </div>
          <div className="mt-4 h-px w-[min(38vw,320px)] overflow-hidden bg-white/10">
            <div
              ref={drainRef}
              className="h-full w-full origin-left bg-white/60"
            />
          </div>
        </div>

        <div
          className="flex items-center justify-center gap-2 sm:gap-6"
          style={{ perspective: "1400px" }}
        >
          {FEEDS.map((feed, i) => {
            const src = FEED_RECORDINGS[feed.id];
            return (
              <div
                key={feed.id}
                style={{
                  transform: `${feed.lift} rotateY(${feed.turn}deg)`,
                  opacity: feed.turn === 0 ? 1 : 0.9,
                  filter: feed.turn === 0 ? undefined : "blur(0.4px)",
                }}
              >
                <div className="w-[min(30vw,224px)] overflow-hidden rounded-2xl border border-white/15 bg-black shadow-[0_30px_80px_rgba(0,0,0,0.55)] sm:rounded-3xl">
                  <div className="relative aspect-[9/19.5] w-full overflow-hidden">
                    {src ? (
                      <video
                        className="h-full w-full object-cover"
                        src={src}
                        muted
                        loop
                        playsInline
                        autoPlay={!reduced}
                        preload="auto"
                        aria-hidden="true"
                      />
                    ) : (
                      <div
                        ref={(el) => {
                          trackRefs.current[i] = el;
                        }}
                        className="absolute inset-x-0 top-0 flex flex-col will-change-transform"
                        style={{ height: `${TRACK * 100}%` }}
                      >
                        {Array.from({ length: CARDS }, (_, c) => (
                          <div
                            key={c}
                            className="relative flex-1 overflow-hidden border-b border-white/5"
                          >
                            {/* Tint sits in its own layer so shifting the hue
                                per card does not also tint the chrome on top. */}
                            <div
                              className="absolute inset-0"
                              style={{
                                background: feed.tint,
                                filter: `hue-rotate(${c * 11}deg)`,
                              }}
                            />
                            <feed.Icon className="absolute left-1/2 top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-1/2 text-white/15 sm:h-12 sm:w-12" />
                            {/* Sits below the platform bar so the top card's
                                chip is not swallowed by it. */}
                            <span className="absolute left-1.5 top-6 rounded-sm bg-black/45 px-1 py-0.5 font-mono text-[6px] uppercase tracking-[0.14em] text-white/55 sm:text-[8px]">
                              placeholder
                            </span>
                            <div className="absolute inset-x-1.5 bottom-1.5 space-y-1">
                              <div className="h-1 w-2/3 rounded-full bg-white/25" />
                              <div className="h-1 w-1/3 rounded-full bg-white/12" />
                            </div>
                            <div className="absolute bottom-4 right-1.5 space-y-1.5">
                              {[0, 1, 2].map((d) => (
                                <div
                                  key={d}
                                  className="h-2 w-2 rounded-full bg-white/20 sm:h-2.5 sm:w-2.5"
                                />
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Platform bar, over whatever is underneath. */}
                    <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1.5 bg-gradient-to-b from-black/70 to-transparent px-2 pb-4 pt-2">
                      <feed.Icon className="h-3 w-3 text-white sm:h-3.5 sm:w-3.5" />
                      <span className="text-[8px] font-medium text-white/80 sm:text-[10px]">
                        {feed.handle}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
