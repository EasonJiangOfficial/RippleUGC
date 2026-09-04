"use client";

/**
 * THE FLOOD. The blue panel stops being a rectangle and becomes water: it
 * slumps, pours over the seam toward the bottom left, slaps the left wall,
 * sloshes until it levels, and then the level rises until the viewport is flat
 * `--landing-blue`.
 *
 * The physics live in `liquid-flood-sim.ts` (a 2D position-based fluid) and
 * the look in `liquid-flood-paint.ts` (a metaball threshold plus a painted
 * surface). Both are headless. This file is only the three things that need
 * React: measuring, scheduling, and the contract in `flood-contract.ts`.
 *
 * ── WHAT THIS COMPONENT ACTUALLY OWNS ─────────────────────────────────────
 * 1. THE MAPPING. The contract speaks in seam COORDINATES with a
 *    layout-dependent unused member — `seamY === height` side by side,
 *    `seamX === width` stacked. The solver wants a rectangle. One place
 *    converts, and `stacked` is the only thing that decides which.
 * 2. THE CLOCK. `progress` is a `MotionValue`, so nothing re-renders; a rAF
 *    loop reads it, and skips the whole frame when it has not moved.
 * 3. THE WARM-UP. The sim caches a keyframe every 2% and can restore from one
 *    in O(1), which is what makes scrubbing backwards free — but only for
 *    keyframes that EXIST. A visitor who flings the scrollbar into the middle
 *    of a cold section would otherwise pay a hundred and fifty steps on one
 *    frame. So idle time fills the whole track in the background, well before
 *    the section is reached.
 */

import { useEffect, useRef } from "react";
import type { FloodRendererProps } from "./flood-contract";
import {
  createFluid,
  stateAt,
  warm,
  type Fluid,
  type FluidConfig,
} from "./liquid-flood-sim";
import {
  createPainter,
  derivePalette,
  type Painter,
} from "./liquid-flood-paint";

/**
 * Particles. The lattice rounds this to cols*rows, so it is a target, not a
 * count. 900 holds the whole solve under a millisecond a step on this machine
 * with room for the paint; a phone gets a coarser lattice for the same reason
 * it gets a smaller image.
 */
const PARTICLES_DESKTOP = 1250;
const PARTICLES_MOBILE = 620;
const MOBILE_MAX_WIDTH = 768;
/** DPR ceiling. Above 2 the metaball buffers cost more than they show. */
const MAX_DPR = 2;
/** Steps of keyframe coverage per idle slice. ~1 ms a step, so this is a
 *  ~4 ms chunk — short enough to fit in the tail of a frame. */
const WARM_CHUNK = 4;

type IdleHandle = { cancel: () => void };

function scheduleIdle(work: (msLeft: () => number) => boolean): IdleHandle {
  let cancelled = false;
  const ric =
    typeof window !== "undefined" &&
    typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback.bind(window)
      : null;

  const tick = (deadline?: IdleDeadline) => {
    if (cancelled) return;
    const left = deadline
      ? () => deadline.timeRemaining()
      : () => 6 - (performance.now() % 6);
    if (work(left)) return;
    if (ric) ric(tick, { timeout: 400 });
    else setTimeout(() => tick(), 32);
  };

  if (ric) ric(tick, { timeout: 400 });
  else setTimeout(() => tick(), 32);
  return {
    cancel: () => {
      cancelled = true;
    },
  };
}

function readLandingBlue(): string {
  if (typeof window === "undefined") return "#002FA7";
  const v = getComputedStyle(document.documentElement).getPropertyValue(
    "--landing-blue",
  );
  return v.trim() || "#002FA7";
}

export default function LiquidFlood({ progress, geometry }: FloodRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !geometry) return;
    const { width, height, seamX, seamY, stacked } = geometry;
    if (width < 2 || height < 2) return;

    const dpr = Math.min(MAX_DPR, Math.max(1, geometry.dpr || 1));
    const palette = derivePalette(readLandingBlue());
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    /**
     * ⚠️ THE ONE PLACE THE CONTRACT'S SEAM PAIR BECOMES A RECTANGLE. Stacked,
     * the blue is the BOTTOM band, so the rectangle starts at x=0 and y=seamY
     * and `seamX` is `width` and means nothing. Side by side it is the RIGHT
     * half, so the rectangle starts at x=seamX and y=0 and `seamY` is `height`
     * and means nothing. Reading the wrong member of the pair does not throw —
     * it silently produces a zero-width block, which is why this is spelled out
     * rather than inlined at three call sites.
     */
    const blockX = stacked ? 0 : Math.max(0, Math.min(width, seamX));
    const blockY = stacked ? Math.max(0, Math.min(height, seamY)) : 0;

    const cfg: FluidConfig = {
      width,
      height,
      blockX,
      blockY,
      stacked,
      particleCount:
        width < MOBILE_MAX_WIDTH ? PARTICLES_MOBILE : PARTICLES_DESKTOP,
    };

    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;

    // ── Reduced motion: the same beginning and the same end, no journey ──
    // Owner-facing behaviour is identical at 0 and at 1; what is removed is the
    // five seconds of water in between, which is exactly what the media query
    // is asking for.
    if (reduced) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const paintFade = (p: number) => {
        ctx2d.setTransform(1, 0, 0, 1, 0, 0);
        ctx2d.clearRect(0, 0, canvas.width, canvas.height);
        if (p <= 0) return;
        ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx2d.globalAlpha = Math.min(1, p);
        ctx2d.fillStyle = palette.base;
        ctx2d.fillRect(0, 0, width, height);
        ctx2d.globalAlpha = 1;
      };
      paintFade(progress.get());
      return progress.on("change", paintFade);
    }

    let fluid: Fluid = createFluid(cfg);
    let painter: Painter | null = createPainter(
      canvas,
      { width, height, dpr, blockX, blockY },
      palette,
    );

    let raf = 0;
    let visible = true;
    let last = Number.NaN;
    let warmed = false;

    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!visible || !painter) return;
      const p = progress.get();
      // Nothing moved: do not repaint. A pinned section sits at a fixed
      // progress for as long as the visitor stops scrolling, and a canvas that
      // redraws anyway is a phone battery being spent on an identical frame.
      if (p === last) return;
      last = p;
      painter.draw(stateAt(fluid, p), p);
    };

    const io = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting);
        // Force the next frame to repaint: the state may have moved while the
        // section was parked off-screen.
        if (visible) last = Number.NaN;
      },
      { rootMargin: "20%" },
    );
    io.observe(canvas);

    const idle = scheduleIdle((msLeft) => {
      if (warmed) return true;
      while (msLeft() > 5 && !warmed) warmed = warm(fluid, WARM_CHUNK);
      return warmed;
    });

    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      idle.cancel();
      painter?.dispose();
      painter = null;
      // Drop the keyframe cache with the fluid — a 1440-wide track holds
      // ~50 snapshots of ~14 KB, which is nothing to hold and nothing to leak.
      fluid = null as unknown as Fluid;
    };
  }, [geometry, progress]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full"
      style={{ willChange: "transform" }}
    />
  );
}
