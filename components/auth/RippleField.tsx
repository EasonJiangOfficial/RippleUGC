"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * RippleField - the blue water-ripple field used by the auth pages (TASK #192).
 *
 * A 2D-canvas "raindrops on water" animation: concentric rings spawn at
 * pseudo-random points (and wherever the pointer moves/taps), expand and fade
 * over a deep-blue gradient with slow drifting glows. There is no prior
 * ripple component on main to restore (the only canvas animation is the
 * landing page's social-icon field), so this is built from scratch with zero
 * dependencies.
 *
 * CSP: the whole animation is driven by this bundled client module, which is
 * loaded through Next's nonced framework scripts and admitted by
 * `script-src 'self' 'nonce-...' 'strict-dynamic'` (see middleware.ts). No
 * inline <script>, no external script loads, no eval, no WebAssembly.
 *
 * Accessibility & perf:
 *  - purely decorative: aria-hidden, never focusable, no interactive children
 *  - honors prefers-reduced-motion (static gradient + frozen rings, no loop)
 *  - pauses the rAF loop when scrolled off-screen or the tab is hidden
 *  - caps devicePixelRatio at 2 and the live ripple pool at a fixed size
 *  - if getContext returns null (jsdom, ancient browsers) it degrades to the
 *    plain blue CSS background and renders nothing else
 */

interface Ripple {
  /** center, in CSS pixels */
  x: number;
  y: number;
  /** performance.now() timestamp at spawn */
  born: number;
  /** total lifetime in ms */
  life: number;
  /** radius the ring expands to over its lifetime, in CSS pixels */
  maxRadius: number;
  /** stroke width at birth, in CSS pixels */
  width: number;
}

const SPAWN_INTERVAL_MS = 900;
const POINTER_THROTTLE_MS = 90;
const MAX_RIPPLES = 48;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function RippleField({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    // No 2D context (jsdom / very old browsers): keep the static CSS blue.
    if (!ctx) return;
    const c = ctx;

    const prefersReduced =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ??
      false;

    let w = 0;
    let h = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const drawBackground = (now: number) => {
      // Deep water base
      const base = c.createLinearGradient(0, 0, 0, h);
      base.addColorStop(0, "#0d3c72");
      base.addColorStop(0.55, "#0a2f5c");
      base.addColorStop(1, "#071f3f");
      c.fillStyle = base;
      c.fillRect(0, 0, w, h);

      // Two slow drifting glows so still water never looks flat
      const minDim = Math.max(1, Math.min(w, h));
      const glows: Array<[number, number, number, string]> = [
        [
          w * (0.32 + 0.06 * Math.sin(now * 0.00011)),
          h * (0.3 + 0.05 * Math.cos(now * 0.00009)),
          minDim * 0.7,
          "rgba(56, 132, 255, 0.16)",
        ],
        [
          w * (0.72 + 0.05 * Math.cos(now * 0.00008)),
          h * (0.68 + 0.06 * Math.sin(now * 0.0001)),
          minDim * 0.6,
          "rgba(96, 165, 250, 0.10)",
        ],
      ];
      for (const [gx, gy, gr, color] of glows) {
        const glow = c.createRadialGradient(gx, gy, 0, gx, gy, gr);
        glow.addColorStop(0, color);
        glow.addColorStop(1, "rgba(56, 132, 255, 0)");
        c.fillStyle = glow;
        c.fillRect(0, 0, w, h);
      }
    };

    const drawRing = (
      x: number,
      y: number,
      radius: number,
      alpha: number,
      lineWidth: number,
    ) => {
      if (radius <= 0 || alpha <= 0.004) return;
      c.beginPath();
      c.arc(x, y, radius, 0, Math.PI * 2);
      c.strokeStyle = `rgba(173, 213, 255, ${alpha})`;
      c.lineWidth = lineWidth;
      c.stroke();
    };

    // Reduced motion: paint one static frame (gradient + a few frozen rings)
    // and only repaint on resize. No animation loop at all.
    if (prefersReduced) {
      const paintStatic = () => {
        resize();
        drawBackground(0);
        const minDim = Math.max(1, Math.min(w, h));
        const staticRings: Array<[number, number, number, number]> = [
          [0.28, 0.34, 0.1, 0.3],
          [0.28, 0.34, 0.17, 0.18],
          [0.66, 0.62, 0.08, 0.28],
          [0.66, 0.62, 0.14, 0.16],
          [0.5, 0.8, 0.06, 0.22],
        ];
        for (const [rx, ry, rr, alpha] of staticRings) {
          drawRing(w * rx, h * ry, minDim * rr, alpha, 1.5);
        }
      };
      paintStatic();
      window.addEventListener("resize", paintStatic);
      return () => window.removeEventListener("resize", paintStatic);
    }

    const ripples: Ripple[] = [];

    const spawn = (x: number, y: number, big: boolean) => {
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      const minDim = Math.max(1, Math.min(w, h));
      ripples.push({
        x,
        y,
        born: performance.now(),
        life: big ? 2600 : 1900 + Math.random() * 900,
        maxRadius: minDim * (big ? 0.32 : 0.1 + Math.random() * 0.12),
        width: big ? 2.5 : 1.25 + Math.random() * 1.25,
      });
    };

    const spawnRandom = () => {
      spawn(
        w * (0.06 + Math.random() * 0.88),
        h * (0.06 + Math.random() * 0.88),
        false,
      );
    };

    // A little initial life so the field is not empty on first paint
    for (let i = 0; i < 4; i++) spawnRandom();

    let raf = 0;
    let running = true;
    let inView = true;

    const frame = (now: number) => {
      if (!running) return;
      if (!inView || document.hidden) {
        raf = requestAnimationFrame(frame);
        return;
      }

      drawBackground(now);

      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        const t = (now - r.born) / r.life;
        if (t >= 1) {
          ripples.splice(i, 1);
          continue;
        }
        const radius = easeOutCubic(t) * r.maxRadius;
        const fade = (1 - t) * (1 - t);
        drawRing(r.x, r.y, radius, fade * 0.5, r.width * (1 - t * 0.6));
        // Trailing inner ring gives the "displaced water" read
        drawRing(r.x, r.y, radius * 0.7, fade * 0.22, r.width * 0.75);
      }

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const spawner = window.setInterval(() => {
      if (inView && !document.hidden) spawnRandom();
    }, SPAWN_INTERVAL_MS);

    // Pointer interaction: drops follow the cursor, taps make bigger waves.
    let lastPointerSpawn = 0;
    const toLocal = (e: PointerEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };
    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastPointerSpawn < POINTER_THROTTLE_MS) return;
      lastPointerSpawn = now;
      const [x, y] = toLocal(e);
      spawn(x, y, false);
    };
    const onPointerDown = (e: PointerEvent) => {
      const [x, y] = toLocal(e);
      spawn(x, y, true);
    };
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerdown", onPointerDown);

    // Pause work when the field is scrolled away or the tab is hidden.
    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            inView = entry.isIntersecting;
          })
        : null;
    observer?.observe(canvas);

    window.addEventListener("resize", resize);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      window.clearInterval(spawner);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerdown", onPointerDown);
      observer?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="ripple-field"
      className={cn("block h-full w-full bg-[#0a2f5c]", className)}
    />
  );
}
