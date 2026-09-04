"use client";

/**
 * ONE CANVAS OF WATER OVER THE TYPEFORM'S STAGE.
 *
 * Owner, 2026-09-04: *"When you hit Next it should show a cool effect ... big
 * water droplets coming down, ripple effects, or any wave effects."* Which of
 * the four plays, and on which ground, is decided in ./water.ts; this file only
 * draws.
 *
 * ═══ WHY A CANVAS AND NOT CSS ══════════════════════════════════════════════
 * A ring that expands from an arbitrary point, three drops that land at three
 * different moments, and a wave whose crest is a sum of three non-harmonic
 * sines are not transforms of a fixed shape, so CSS cannot express them without
 * a DOM node per ripple. One canvas is one composite for all four, and it is
 * torn down between transitions rather than retained.
 *
 * ═══ IT CAN NEVER MAKE ANYONE WAIT, AND IT CAN NEVER HIDE A QUESTION ═══════
 * The canvas sits BEHIND the form (`z-0` under the form's `z-10`), is
 * `pointer-events-none` and `aria-hidden`, and the incoming screen is already
 * in the DOM and readable before the first frame is drawn. The run is capped at
 * {@link WATER_MAX_MS}. A visitor who presses Next again mid-transition simply
 * restarts it: the effect cleans its own frame and re-runs, with nothing to
 * cancel and nothing to strand.
 *
 * ⚠️ `prefers-reduced-motion` DRAWS EXACTLY ONE FRAME AND STOPS — the settled
 * one — the same contract the flow's CSS gets from a zeroed `--duration-state`.
 * ⛔ It is read here rather than in CSS because a `requestAnimationFrame` loop
 * is not stopped by a zeroed duration, which is the lesson the direction
 * canvases this replaces already recorded.
 *
 * ⛔ PROGRESSIVE ENHANCEMENT, NOT A PATCH: no 2D context (an old browser, a
 * blocked canvas, jsdom) means no water, and the flow is complete without it.
 */
import { useEffect, useRef, type RefObject } from "react";

import { floodEdgePath } from "@/components/landing/word-stack-motion";
import {
  WATER_MAX_ALPHA,
  waterDurationMs,
  waterEffectFor,
  type WaterEffect,
} from "./water";

/** Fast in, settled out. The same character as the flow's `--flow-ease`. */
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/**
 * Every alpha in this file goes through here. `k` is a share of the measured
 * ceiling, never an absolute opacity, so no effect can be tuned past the
 * contrast floor by editing one line in one function.
 */
const alpha = (k: number) => clamp01(k) * WATER_MAX_ALPHA;

interface Frame {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  ink: string;
  /** Where the Next button was, in canvas coordinates. */
  ox: number;
  oy: number;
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
 * 1 — DROPLETS. Three big drops, staggered, each falling to its own depth and
 * landing as two expanding rings. The drop is drawn as a stretched ellipse
 * because a falling drop IS elongated; a circle reads as a bubble.
 */
const DROPS = [
  { x: 0.24, land: 0.52, at: 0 },
  { x: 0.56, land: 0.66, at: 0.14 },
  { x: 0.82, land: 0.44, at: 0.26 },
] as const;

function drawDroplets(f: Frame, t: number) {
  const maxR = Math.min(f.w, f.h) * 0.24;
  for (const drop of DROPS) {
    const u = clamp01((t - drop.at) / (1 - drop.at));
    if (u <= 0) continue;
    const x = drop.x * f.w;
    const landY = drop.land * f.h;
    if (u < 0.42) {
      const fall = u / 0.42;
      const y = -0.08 * f.h + (landY + 0.08 * f.h) * ease(fall);
      f.ctx.globalAlpha = alpha(1);
      f.ctx.beginPath();
      f.ctx.ellipse(x, y, f.h * 0.012, f.h * 0.03, 0, 0, Math.PI * 2);
      f.ctx.fill();
    } else {
      const s = (u - 0.42) / 0.58;
      ring(f, x, landY, ease(s) * maxR, alpha(1 - s), 1 + 2.5 * (1 - s));
      ring(f, x, landY, ease(clamp01(s - 0.22)) * maxR * 0.8, alpha(0.62 * (1 - s)), 1);
    }
  }
}

/**
 * 2 — THE WAVE SWEEP. The word stack's own flood crest, crossing the stage.
 *
 * ⚠️ IT IS THE SAME GENERATOR, IMPORTED, NOT A SECOND WAVE. `floodEdgePath`
 * draws in a 0..120 x 0..1000 box with the water to the RIGHT of the curve
 * (components/landing/word-stack-motion.ts), so the crest band sits between
 * x = 66 and x = 120 and the transform below maps those 54 units across the
 * full stage width. Copying the maths here is how the landing would end up with
 * two waves that no longer match.
 */
function drawSweep(f: Frame, t: number) {
  const path = new Path2D(floodEdgePath(0.15 + t * 0.55));
  // 54 units is the crest band (x = 66..120 in the path's own box), mapped
  // across the full stage width so the wave has the stage's own scale.
  const sx = f.w / 54;
  const sy = f.h / 1000;
  /*
   * ⚠️ THE CREST CROSSES THE WHOLE STAGE, RIGHT TO LEFT, AND THE FIRST BUILD
   * DID NOT. Its `tx` left the crest parked just past the right edge for the
   * whole run, so all that entered the frame were the wave's lobes: measured at
   * 300ms on the real page, the painted region was x = 760..1031 of 1032 and it
   * read as two blobs beside the ghost numeral rather than as water arriving.
   * The crest now starts at 1.10w and finishes at -0.12w, so the water body
   * (everything to the RIGHT of the curve) genuinely floods the stage and
   * drains as the alpha closes.
   *
   * RIGHT TO LEFT because that is the direction the page's own flood already
   * travels — DESIGN.md, the word stack: *"the blue wave sweeping in from the
   * right is the water taking the screen"*.
   */
  const tx = (-0.12 - 1.22 * ease(t)) * f.w;
  f.ctx.save();
  f.ctx.setTransform(1, 0, 0, 1, 0, 0);
  f.ctx.translate(tx, 0);
  f.ctx.scale(sx, sy);
  f.ctx.globalAlpha = alpha(Math.sin(Math.PI * t));
  f.ctx.fill(path);
  f.ctx.restore();
}

/** 3 — A RIPPLE FROM THE BUTTON THE VISITOR JUST PRESSED. */
function drawRing(f: Frame, t: number) {
  const maxR =
    1.1 *
    Math.hypot(Math.max(f.ox, f.w - f.ox), Math.max(f.oy, f.h - f.oy));
  for (const delay of [0, 0.2, 0.38]) {
    const u = clamp01((t - delay) / (1 - delay));
    if (u <= 0) continue;
    ring(f, f.ox, f.oy, ease(u) * maxR, alpha(1 - u), 0.5 + 3 * (1 - u));
  }
}

/** 4 — THE CALM. Rings that are already wide, settling inward and going out. */
function drawCalm(f: Frame, t: number) {
  const base = Math.min(f.w, f.h);
  const x = f.w * 0.5;
  const y = f.h * 0.55;
  for (const [i, r] of [0.32, 0.48, 0.66].entries()) {
    const u = clamp01((t - i * 0.1) / (1 - i * 0.1));
    ring(f, x, y, base * r * (1 - 0.08 * ease(u)), alpha(0.8 * (1 - u)), 1);
  }
}

const DRAW: Record<WaterEffect, (f: Frame, t: number) => void> = {
  droplets: drawDroplets,
  sweep: drawSweep,
  ring: drawRing,
  calm: drawCalm,
};

export function WaterTransition({
  step,
  isReveal,
  originRef,
}: {
  /** The screen just ARRIVED at. Step 0 is the resting state and draws nothing. */
  step: number;
  isReveal: boolean;
  /** The Next button, so effect 3's ripple starts where the finger was. */
  originRef: RefObject<HTMLButtonElement | null>;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  /*
   * ⚠️ NOTHING PLAYS ON FIRST PAINT. The stage is a normal-flow section a
   * visitor scrolls to; splashing water at a screen nobody navigated to is
   * motion they did not ask for, and it would fire on every mount of
   * /pricing/decide's restored-answers path too.
   */
  const played = useRef(false);

  useEffect(() => {
    if (!played.current) {
      played.current = true;
      return;
    }
    if (step <= 0) return;
    /*
     * ⛔ THE REVEAL GETS NO WATER, for the same reason app/globals.css refuses
     * to slide it: it is where the money is, and nothing may be moving behind a
     * figure somebody is mid-read of. It is also the one screen that uses
     * `--loud-link` as TEXT (the uplift figure, the comparison values, the
     * top-up sentence), and on Klein blue that token is 4.13:1 under the wave's
     * measured ceiling -- fine for the border it is everywhere else, under the
     * floor for a sentence. The reveal keeps the mount's own ground too, so the
     * arrival is a change of subject rather than of scenery.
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
     * The ink is the ground's OWN text colour, read AFTER the ground has
     * flipped — so the water is always legible-adjacent on the plate it lands
     * on, on all four grounds, with no per-ground colour table here. ⛔ No hex
     * fallback that names a palette colour: plain white at low alpha is a
     * neutral, which is what a runtime with no stylesheet should get.
     */
    const ink = styles.getPropertyValue("--loud-text").trim() || "#ffffff";
    // ⚠️ THE RAW STRING, NOT A `parseFloat`. Chromium serialises the computed
    // `--duration-state` as `.2s`, so a bare parseFloat yields 0.2 and the whole
    // transition finishes in under a millisecond. See `parseCssTimeMs`.
    const durationMs = waterDurationMs(
      styles.getPropertyValue("--duration-state"),
    );

    const btn = originRef.current?.getBoundingClientRect();
    const frame: Frame = {
      ctx,
      w,
      h,
      ink,
      ox: btn ? btn.left + btn.width / 2 - rect.left : w * 0.5,
      oy: btn ? btn.top + btn.height / 2 - rect.top : h * 0.86,
    };

    const effect = waterEffectFor(step);
    const paint = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = ink;
      ctx.fillStyle = ink;
      DRAW[effect](frame, t);
      ctx.globalAlpha = 1;
    };

    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduce) {
      // ⛔ ONE FRAME, NO LOOP. The settled frame of every effect is an empty
      // stage, so a visitor who asked for no motion gets the new question on
      // the new ground and nothing moving at all.
      paint(1);
      return () => ctx.clearRect(0, 0, w, h);
    }

    let raf = 0;
    const start = performance.now();
    canvas.style.willChange = "opacity";
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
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
  }, [step, isReveal, originRef]);

  return (
    <canvas
      ref={ref}
      data-flow-water=""
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 h-full w-full"
    />
  );
}
