"use client";

/**
 * THE CRESTS THAT TRAIL THE RING — the canvas half of the typeform's one move.
 *
 * The move itself is CSS (app/globals.css, `[data-flow-ring]`): a drop in the
 * next ground's colour lands on the chosen answer and expands as a ring until
 * it IS the next ground. What a ring of colour cannot do on its own is read as
 * water rather than as a wipe, and that is this file's whole job: three fainter
 * crests follow the colour front out from the same origin, each a little
 * behind the last and each a little dimmer, then the water is still.
 *
 * ═══ ONE CLOCK, ONE ORIGIN ═════════════════════════════════════════════════
 * The origin and the radius are the ring's own — EarningsFlow.tsx measures
 * them once per Next and writes them to the stage as `--flow-ox`, `--flow-oy`
 * and `--flow-r`; custom properties inherit, so this canvas reads them back
 * from its own computed style and nothing is passed twice. The run length is
 * `waterDurationMs`, the same `drop + ring` the keyframes play, so the last
 * crest and the colour front end in the same frame.
 *
 * ═══ IT CAN NEVER MAKE ANYONE WAIT, AND IT CAN NEVER HIDE A QUESTION ═══════
 * The canvas sits BEHIND the form (`z-0` under the form's `z-10`), is
 * `pointer-events-none` and `aria-hidden`, and the incoming screen is already
 * in the DOM before the first frame is drawn. A visitor who presses Next again
 * mid-run simply starts the next run: the effect clears its own frame and
 * re-runs, with nothing to cancel and nothing to strand.
 *
 * ⚠️ `prefers-reduced-motion` DRAWS EXACTLY ONE FRAME AND STOPS — the settled
 * one, which is an empty stage. ⛔ It is read here rather than in CSS because a
 * `requestAnimationFrame` loop is not stopped by a zeroed duration.
 *
 * ⛔ PROGRESSIVE ENHANCEMENT, NOT A PATCH: no 2D context (an old browser, a
 * blocked canvas, jsdom) means no crests, and the move is complete without
 * them — the ring is CSS and plays regardless.
 */
import { useEffect, useRef } from "react";

import {
  WATER_BEATS,
  WATER_MAX_ALPHA,
  WATER_RUN_UNITS,
  waterDurationMs,
  waterEase,
} from "./water";

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/**
 * Every alpha in this file goes through here. `k` is a share of the measured
 * ceiling, never an absolute opacity, so no crest can be tuned past the
 * contrast floor by editing one line in one function.
 */
const alpha = (k: number) => clamp01(k) * WATER_MAX_ALPHA;

interface Frame {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** Where the drop landed, in canvas coordinates, and how far the ring goes. */
  ox: number;
  oy: number;
  r: number;
}

/** `a` is an ALREADY-CEILINGED alpha: every caller passes `alpha(k)`. */
function ring(f: Frame, x: number, y: number, r: number, a: number, width: number) {
  if (a <= 0 || r <= 0) return;
  f.ctx.globalAlpha = a;
  f.ctx.lineWidth = width;
  f.ctx.beginPath();
  f.ctx.arc(x, y, r, 0, Math.PI * 2);
  f.ctx.stroke();
}

/**
 * The three crests: how far behind the colour front each one rides (a share of
 * the ring's own clock) and how much of the ceiling it gets. The first is the
 * brightest and the closest; the last is barely there. A real ripple's train
 * is exactly this — every following crest lower than the one before it.
 */
const CRESTS = [
  { lag: 0.06, k: 1 },
  { lag: 0.14, k: 0.66 },
  { lag: 0.24, k: 0.4 },
] as const;

/** Where the drop lands, as a share of the run: the ring's clock starts here. */
const IMPACT = WATER_BEATS.drop / WATER_RUN_UNITS;

/**
 * Forward: the crests spread outward behind the front and fade as it settles.
 * Back: the same three, drawn on the same clock run backwards, so they close
 * in on the button ahead of the draining ring.
 */
function drawCrests(f: Frame, t: number, back: boolean) {
  const u = clamp01((t - IMPACT) / (1 - IMPACT));
  if (u <= 0) return;
  for (const crest of CRESTS) {
    const s = clamp01((u - crest.lag) / (1 - crest.lag));
    if (s <= 0) continue;
    const spread = back ? 1 - waterEase(s) : waterEase(s);
    // Fade with the settle, and fade faster the further back the crest is.
    ring(f, f.ox, f.oy, spread * f.r, alpha(crest.k * (1 - s)), 1 + 1.5 * (1 - s));
  }
}

export function WaterTransition({
  run,
  dir,
  isReveal,
}: {
  /** Increments on every navigation that plays; 0 is the resting state. */
  run: number;
  dir: "forward" | "back";
  isReveal: boolean;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    // ⚠️ NOTHING PLAYS ON FIRST PAINT: `run` is 0 until the visitor navigates,
    // on /pricing/decide's restored-answers mount included.
    if (run <= 0) return;
    /*
     * ⛔ NOTHING TRAILS BEHIND THE MONEY. The ring still carries the reveal's
     * ground in (it is the ground arriving, the same as every other screen),
     * but the crests are decoration and a figure somebody is about to read
     * gets none behind it. It is also the one screen that uses `--loud-link`
     * as TEXT, which on Klein blue is 4.13:1 under the ceiling — fine for the
     * border it is everywhere else, under the floor for a sentence.
     */
    if (isReveal) return;
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    // A stage with no layout has nothing to paint on, and this is also what
    // keeps the whole loop out of jsdom, where every rect is zero.
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = getComputedStyle(canvas);
    /*
     * The ink is the ground's OWN text colour — the ground the ring is
     * painting, since the tokens flipped with the step — so the crests are
     * legible-adjacent on the plate they cross, on all four grounds, with no
     * per-ground colour table here. ⛔ No hex fallback that names a palette
     * colour: plain white at low alpha is a neutral, which is what a runtime
     * with no stylesheet should get.
     */
    const ink = styles.getPropertyValue("--loud-text").trim() || "#ffffff";
    // ⚠️ THE RAW STRING, NOT A `parseFloat`. Chromium serialises the computed
    // `--duration-state` as `.2s`, so a bare parseFloat yields 0.2 and the whole
    // run finishes in under a millisecond. See `parseCssTimeMs`.
    const durationMs = waterDurationMs(styles.getPropertyValue("--duration-state"));
    const px = (name: string, fallback: number) => {
      const n = Number.parseFloat(styles.getPropertyValue(name));
      return Number.isFinite(n) ? n : fallback;
    };
    const frame: Frame = {
      ctx,
      w,
      h,
      ox: px("--flow-ox", w * 0.5),
      oy: px("--flow-oy", h * 0.86),
      r: px("--flow-r", Math.hypot(w, h)),
    };
    const back = dir === "back";

    const paint = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = ink;
      drawCrests(frame, t, back);
      ctx.globalAlpha = 1;
    };

    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduce) {
      // ⛔ ONE FRAME, NO LOOP. The settled frame is an empty stage, so a
      // visitor who asked for no motion gets the new question on the new
      // ground and nothing moving at all. (The run is never started under
      // reduced motion anyway — this is the belt to that brace.)
      paint(1);
      return () => ctx.clearRect(0, 0, w, h);
    }

    let raf = 0;
    const start = performance.now();
    canvas.style.willChange = "opacity";
    const tick = (now: number) => {
      const t = durationMs <= 0 ? 1 : Math.min(1, (now - start) / durationMs);
      paint(t);
      if (t < 1) raf = requestAnimationFrame(tick);
      else canvas.style.willChange = "";
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      canvas.style.willChange = "";
      ctx.clearRect(0, 0, w, h);
    };
  }, [run, dir, isReveal]);

  return (
    <canvas
      ref={ref}
      data-flow-water=""
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 h-full w-full"
    />
  );
}
