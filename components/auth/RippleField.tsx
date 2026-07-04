"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * RippleField — decorative pixel-grid ripple panel for auth pages.
 *
 * Neutral background matches `--background` (light grey / dark zinc). Ripples
 * expand as quantized pixel rings — a techno/digital read, not smooth water.
 * CSP-safe: bundled client canvas only, no inline scripts or external loads.
 */
interface Ripple {
  x: number;
  y: number;
  born: number;
  life: number;
  maxRadius: number;
}

const PIXEL = 8;
const SPAWN_INTERVAL_MS = 900;
const POINTER_THROTTLE_MS = 90;
const MAX_RIPPLES = 40;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function readThemeColors(): {
  background: string;
  rippleRgb: string;
  gridRgb: string;
} {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const background =
    styles.getPropertyValue("--background").trim() || "#f7f7f8";
  const primary =
    styles.getPropertyValue("--color-primary").trim() || "#2563eb";
  const isDark = root.classList.contains("dark");
  return {
    background,
    rippleRgb: primary,
    gridRgb: isDark ? "113, 113, 122" : "161, 161, 170",
  };
}

function hexToRgb(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return "37, 99, 235";
  return `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}`;
}

export function RippleField({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d", { alpha: false });
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const c = ctx;

    let w = 0;
    let h = 0;
    let theme = readThemeColors();

    const resize = () => {
      theme = readThemeColors();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const drawBackground = () => {
      c.fillStyle = theme.background;
      c.fillRect(0, 0, w, h);

      const cols = Math.ceil(w / PIXEL);
      const rows = Math.ceil(h / PIXEL);
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const checker = (gx + gy) % 2 === 0;
          c.fillStyle = `rgba(${theme.gridRgb}, ${checker ? 0.045 : 0.02})`;
          c.fillRect(gx * PIXEL, gy * PIXEL, PIXEL - 1, PIXEL - 1);
        }
      }
    };

    const drawPixelRing = (
      cx: number,
      cy: number,
      radius: number,
      alpha: number,
      thick: number,
    ) => {
      if (radius <= 0 || alpha <= 0.02) return;
      const rgb = hexToRgb(theme.rippleRgb);
      const minR = Math.max(0, radius - thick);
      const maxR = radius + thick * 0.5;
      const x0 = Math.floor((cx - maxR - PIXEL) / PIXEL);
      const x1 = Math.ceil((cx + maxR + PIXEL) / PIXEL);
      const y0 = Math.floor((cy - maxR - PIXEL) / PIXEL);
      const y1 = Math.ceil((cy + maxR + PIXEL) / PIXEL);

      for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
          const px = gx * PIXEL + PIXEL / 2;
          const py = gy * PIXEL + PIXEL / 2;
          const dist = Math.hypot(px - cx, py - cy);
          if (dist < minR || dist > maxR) continue;
          const band = 1 - Math.abs(dist - radius) / (thick + 0.001);
          const a = alpha * Math.max(0, Math.min(1, band));
          if (a < 0.04) continue;
          c.fillStyle = `rgba(${rgb}, ${a})`;
          c.fillRect(gx * PIXEL, gy * PIXEL, PIXEL - 1, PIXEL - 1);
        }
      }
    };

    const prefersReduced =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ??
      false;

    if (prefersReduced) {
      const paintStatic = () => {
        resize();
        drawBackground();
        const minDim = Math.max(1, Math.min(w, h));
        drawPixelRing(w * 0.35, h * 0.4, minDim * 0.12, 0.35, PIXEL * 2);
        drawPixelRing(w * 0.65, h * 0.55, minDim * 0.1, 0.25, PIXEL * 2);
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
        life: big ? 2400 : 1800 + Math.random() * 700,
        maxRadius: minDim * (big ? 0.28 : 0.08 + Math.random() * 0.1),
      });
    };

    const spawnRandom = () => {
      spawn(
        w * (0.08 + Math.random() * 0.84),
        h * (0.08 + Math.random() * 0.84),
        false,
      );
    };

    for (let i = 0; i < 3; i++) spawnRandom();

    let raf = 0;
    let running = true;
    let inView = true;

    const frame = (now: number) => {
      if (!running) return;
      if (!inView || document.hidden) {
        raf = requestAnimationFrame(frame);
        return;
      }

      drawBackground();

      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        const t = (now - r.born) / r.life;
        if (t >= 1) {
          ripples.splice(i, 1);
          continue;
        }
        const rawRadius = easeOutCubic(t) * r.maxRadius;
        const radius = Math.floor(rawRadius / PIXEL) * PIXEL;
        const fade = (1 - t) * (1 - t);
        drawPixelRing(r.x, r.y, radius, fade * 0.62, PIXEL);
        if (radius >= PIXEL * 2) {
          drawPixelRing(r.x, r.y, radius - PIXEL * 2, fade * 0.28, PIXEL);
        }
        if (radius >= PIXEL * 4) {
          drawPixelRing(r.x, r.y, radius - PIXEL * 4, fade * 0.14, PIXEL);
        }
      }

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const spawner = window.setInterval(() => {
      if (inView && !document.hidden) spawnRandom();
    }, SPAWN_INTERVAL_MS);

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
      className={cn("block h-full w-full bg-[var(--background)]", className)}
    />
  );
}
