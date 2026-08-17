"use client";

/**
 * React wrapper for THE CHANNEL's generative mini-canvases. The actual
 * drawing lives in channel-drawers.ts (pure functions of time); this
 * component owns the DOM canvas, DPR-aware sizing, the rAF loop, and the
 * reduced-motion / off-screen still-frame path.
 */

import { useEffect, useRef } from "react";
import { useInView, useReducedMotion } from "framer-motion";
import { DRAWERS, FINAL_T, START_T, type ChannelVariant } from "./channel-drawers";

export type { ChannelVariant };

interface ChannelCanvasProps {
  variant: ChannelVariant;
  label: string;
  className?: string;
}

export function ChannelCanvas({ variant, label, className }: ChannelCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inView = useInView(wrapRef, { margin: "80px 0px 80px 0px" });
  const reduced = useReducedMotion() ?? false;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrapper = wrapRef.current;
    if (!canvas || !wrapper) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cssW = 0;
    let cssH = 0;
    const still = reduced || !inView;

    // The canvas element carries .fable-mono, so its computed font-family is
    // the route-scoped JetBrains Mono stack (hashed next/font name included).
    const monoFont =
      getComputedStyle(canvas).fontFamily || "ui-monospace, monospace";

    const paint = (t: number) => {
      ctx.clearRect(0, 0, cssW, cssH);
      DRAWERS[variant](ctx, cssW, cssH, t, monoFont);
    };

    const resize = () => {
      cssW = wrapper.clientWidth;
      cssH = wrapper.clientHeight;
      // Setting canvas.width WIPES the bitmap, so the still frame must be
      // repainted here (the animated path repaints on the next rAF anyway).
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (still) paint(FINAL_T[variant]);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrapper);

    if (still) {
      return () => ro.disconnect();
    }

    let raf = 0;
    const start = performance.now();
    const loop = (now: number) => {
      paint((now - start) / 1000 + START_T[variant]);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [variant, inView, reduced]);

  return (
    <div
      ref={wrapRef}
      role="img"
      aria-label={label}
      className={`overflow-hidden rounded-[12px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] ${className ?? ""}`}
    >
      <canvas ref={canvasRef} aria-hidden="true" className="fable-mono h-full w-full" />
    </div>
  );
}
