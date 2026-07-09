"use client";

/**
 * Shader-lite backgrounds for the two big bento cells: slow aqua caustics
 * drifting over ink, 2D canvas only. Two variants so the cells do not twin:
 * "bloom" is drifting soft light pools, "rings" is faint expanding wavefronts.
 * Capped at 24fps, intersection-gated, one still frame under reduced motion.
 */

import { useEffect, useRef } from "react";
import { useInView, useReducedMotion } from "framer-motion";
import { accentAlpha } from "./tokens";

interface CausticCanvasProps {
  variant: "bloom" | "rings";
}

function drawBloom(c: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const blobs = [
    { ax: 0.26, ay: 0.3, fx: 0.05, fy: 0.037, r: 0.5, alpha: 0.16 },
    { ax: 0.74, ay: 0.55, fx: 0.041, fy: 0.055, r: 0.42, alpha: 0.13 },
    { ax: 0.48, ay: 0.85, fx: 0.033, fy: 0.047, r: 0.55, alpha: 0.10 },
  ];
  for (const b of blobs) {
    const x = (b.ax + Math.sin(t * b.fx * Math.PI * 2 + b.ax * 9) * 0.16) * w;
    const y = (b.ay + Math.cos(t * b.fy * Math.PI * 2 + b.ay * 7) * 0.13) * h;
    const r = b.r * Math.max(w, h);
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, accentAlpha(b.alpha));
    g.addColorStop(0.45, accentAlpha(b.alpha * 0.38));
    g.addColorStop(1, accentAlpha(0));
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  }
  // Bright caustic filaments where two pools graze each other: thin drifting
  // arcs that give the cell visible life in a still frame.
  for (let i = 0; i < 3; i++) {
    const cx = (0.3 + 0.22 * i + Math.sin(t * 0.05 + i * 2.1) * 0.1) * w;
    const cy = (0.35 + 0.16 * i + Math.cos(t * 0.04 + i * 1.7) * 0.12) * h;
    const rr = (0.16 + 0.05 * i) * Math.max(w, h);
    const a0 = t * 0.07 + i * 2.4;
    c.strokeStyle = accentAlpha(0.1);
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(cx, cy, rr, a0, a0 + Math.PI * 0.9);
    c.stroke();
  }
}

function drawRings(c: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const cx = w * 0.78;
  const cy = h * 0.24;
  const maxR = Math.hypot(w, h);
  for (let i = 0; i < 5; i++) {
    const age = (t * 0.11 + i / 5) % 1;
    const r = age * maxR;
    const alpha = Math.sin(Math.PI * age) * 0.13;
    if (alpha <= 0) continue;
    c.strokeStyle = accentAlpha(alpha);
    c.lineWidth = 26 * (1 - age) + 4;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();
  }
  const g = c.createRadialGradient(cx, cy, 0, cx, cy, maxR * 0.5);
  g.addColorStop(0, accentAlpha(0.12));
  g.addColorStop(1, accentAlpha(0));
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
}

export function CausticCanvas({ variant }: CausticCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inView = useInView(wrapRef, { margin: "60px 0px 60px 0px" });
  const reduced = useReducedMotion() ?? false;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrapper = wrapRef.current;
    if (!canvas || !wrapper) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let cssW = 0;
    let cssH = 0;
    const still = reduced || !inView;

    const paint = (t: number) => {
      ctx.clearRect(0, 0, cssW, cssH);
      if (variant === "bloom") drawBloom(ctx, cssW, cssH, t);
      else drawRings(ctx, cssW, cssH, t);
      // Text guard: both cells set their type on the left, so the left half
      // shelves down to ink no matter where the light pools drift. Keeps the
      // muted body copy >= 4.5:1 at the brightest caustic peak (pass-3
      // contrast audit) while the open right side stays fully lit.
      const guard = ctx.createLinearGradient(0, 0, cssW * 0.85, 0);
      guard.addColorStop(0, "rgba(10, 14, 26, 0.78)");
      guard.addColorStop(0.6, "rgba(10, 14, 26, 0.42)");
      guard.addColorStop(1, "rgba(10, 14, 26, 0)");
      ctx.fillStyle = guard;
      ctx.fillRect(0, 0, cssW, cssH);
    };

    const resize = () => {
      cssW = wrapper.clientWidth;
      cssH = wrapper.clientHeight;
      // Setting canvas.width WIPES the bitmap, so the still frame must be
      // repainted here (the animated path repaints on the next rAF anyway).
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (still) paint(3.2);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrapper);

    if (still) {
      return () => ro.disconnect();
    }

    let raf = 0;
    let last = 0;
    const start = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 41) return; // ~24fps is plenty for caustics
      last = now;
      paint((now - start) / 1000);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [variant, inView, reduced]);

  return (
    <div ref={wrapRef} aria-hidden="true" className="absolute inset-0">
      <canvas ref={canvasRef} className="h-full w-full" />
    </div>
  );
}
