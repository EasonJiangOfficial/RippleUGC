"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * RippleField — pixel-grid ripple panel for auth pages.
 *
 * Visible retro pixel field with chunky, expanding ring waves. CSP-safe:
 * bundled client canvas only.
 */
interface PixelRing {
  cx: number;
  cy: number;
  born: number;
  life: number;
  maxRadiusCells: number;
}

interface PixelRipple {
  cx: number;
  cy: number;
  born: number;
  life: number;
  maxRadiusCells: number;
}

const PIXEL = 8;
const GAP = 1;
const SPAWN_INTERVAL_MS = 3200;
const POINTER_THROTTLE_MS = 180;
const MAX_RINGS = 6;
const MAX_RIPPLES = 10;
const FIELD_BG = "#f6f7f9";
const FIELD_BG_ALT = "#eceef2";

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function readRippleRgb(): string {
  const primary =
    getComputedStyle(document.documentElement)
      .getPropertyValue("--color-primary")
      .trim() || "#2563eb";
  return hexToRgb(primary);
}

function hexToRgb(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return "37, 99, 235";
  return `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}`;
}

function paintRingBand(
  glow: Float32Array,
  cols: number,
  rows: number,
  cx: number,
  cy: number,
  radiusCells: number,
  strength: number,
  thickness = 1.35,
) {
  if (radiusCells <= 0 || strength <= 0) return;

  const rOuter = radiusCells + 0.25;
  const rInner = Math.max(0, radiusCells - thickness);
  const minX = Math.max(0, Math.floor(cx - rOuter - 1));
  const maxX = Math.min(cols - 1, Math.ceil(cx + rOuter + 1));
  const minY = Math.max(0, Math.floor(cy - rOuter - 1));
  const maxY = Math.min(rows - 1, Math.ceil(cy + rOuter + 1));

  for (let gy = minY; gy <= maxY; gy++) {
    for (let gx = minX; gx <= maxX; gx++) {
      const dx = gx + 0.5 - cx;
      const dy = gy + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      if (dist >= rInner && dist <= rOuter) {
        const idx = gy * cols + gx;
        glow[idx] = Math.min(1, glow[idx] + strength);
      }
    }
  }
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
    let cols = 0;
    let rows = 0;
    let rippleRgb = readRippleRgb();
    let glow: Float32Array = new Float32Array(0);

    const resize = () => {
      rippleRgb = readRippleRgb();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.max(1, Math.ceil(w / PIXEL));
      rows = Math.max(1, Math.ceil(h / PIXEL));
      glow = new Float32Array(cols * rows);
    };
    resize();

    const drawBackground = () => {
      const grad = c.createLinearGradient(0, 0, w * 0.25, h);
      grad.addColorStop(0, FIELD_BG);
      grad.addColorStop(1, FIELD_BG_ALT);
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
    };

    const drawPixelField = () => {
      const cell = PIXEL - GAP;
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const idx = gy * cols + gx;
          const pulse = glow[idx];
          const baseAlpha = 0.07 + ((gx + gy) % 2) * 0.025;
          const alpha = Math.min(0.95, baseAlpha + pulse * 0.82);
          c.fillStyle = `rgba(${rippleRgb}, ${alpha})`;
          c.fillRect(gx * PIXEL, gy * PIXEL, cell, cell);
        }
      }
    };

    const decayGlow = (factor: number) => {
      for (let i = 0; i < glow.length; i++) {
        glow[i] *= factor;
        if (glow[i] < 0.015) glow[i] = 0;
      }
    };

    const prefersReduced =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ??
      false;

    if (prefersReduced) {
      const paintStatic = () => {
        resize();
        drawBackground();
        const cx = cols * 0.58;
        const cy = rows * 0.44;
        paintRingBand(glow, cols, rows, cx, cy, Math.min(cols, rows) * 0.14, 0.55);
        paintRingBand(glow, cols, rows, cx, cy, Math.min(cols, rows) * 0.2, 0.35);
        paintRingBand(
          glow,
          cols,
          rows,
          cols * 0.35,
          rows * 0.62,
          Math.min(cols, rows) * 0.1,
          0.4,
        );
        drawPixelField();
      };
      paintStatic();
      window.addEventListener("resize", paintStatic);
      return () => window.removeEventListener("resize", paintStatic);
    }

    const rings: PixelRing[] = [];
    const ripples: PixelRipple[] = [];

    const toCell = (x: number, y: number): [number, number] => [
      x / PIXEL,
      y / PIXEL,
    ];

    const spawnRing = (x: number, y: number, big = false) => {
      const [cx, cy] = toCell(x, y);
      rings.push({
        cx,
        cy,
        born: performance.now(),
        life: big ? 9000 : 7200 + Math.random() * 1600,
        maxRadiusCells:
          Math.min(cols, rows) * (big ? 0.34 : 0.22 + Math.random() * 0.12),
      });
      if (rings.length > MAX_RINGS) rings.shift();
    };

    const spawnRipple = (x: number, y: number) => {
      const [cx, cy] = toCell(x, y);
      ripples.push({
        cx,
        cy,
        born: performance.now(),
        life: 4200 + Math.random() * 1200,
        maxRadiusCells: 4 + Math.random() * 7,
      });
      if (ripples.length > MAX_RIPPLES) ripples.shift();
    };

    const spawnRandom = () => {
      spawnRing(
        w * (0.15 + Math.random() * 0.7),
        h * (0.15 + Math.random() * 0.7),
        Math.random() > 0.55,
      );
    };

    spawnRandom();
    spawnRandom();
    spawnRing(w * 0.58, h * 0.44, true);

    let raf = 0;
    let running = true;
    let inView = true;

    const frame = (now: number) => {
      if (!running) return;
      if (!inView || document.hidden) {
        raf = requestAnimationFrame(frame);
        return;
      }

      decayGlow(0.9);
      drawBackground();

      for (let i = rings.length - 1; i >= 0; i--) {
        const ring = rings[i];
        const t = (now - ring.born) / ring.life;
        if (t >= 1) {
          rings.splice(i, 1);
          continue;
        }
        const eased = easeOutCubic(t);
        const radiusCells = Math.floor(eased * ring.maxRadiusCells);
        const strength = (1 - t) * 0.75;
        paintRingBand(glow, cols, rows, ring.cx, ring.cy, radiusCells, strength);
        if (radiusCells > 2) {
          paintRingBand(
            glow,
            cols,
            rows,
            ring.cx,
            ring.cy,
            radiusCells - 2,
            strength * 0.35,
            0.9,
          );
        }
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i];
        const t = (now - ripple.born) / ripple.life;
        if (t >= 1) {
          ripples.splice(i, 1);
          continue;
        }
        const radiusCells = Math.floor(easeOutCubic(t) * ripple.maxRadiusCells);
        paintRingBand(
          glow,
          cols,
          rows,
          ripple.cx,
          ripple.cy,
          radiusCells,
          (1 - t) * 0.55,
          1,
        );
      }

      drawPixelField();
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
      const ts = performance.now();
      if (ts - lastPointerSpawn < POINTER_THROTTLE_MS) return;
      lastPointerSpawn = ts;
      const [x, y] = toLocal(e);
      spawnRipple(x, y);
    };
    const onPointerDown = (e: PointerEvent) => {
      const [x, y] = toLocal(e);
      spawnRing(x, y, true);
      spawnRipple(x, y);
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
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: FIELD_BG }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-testid="ripple-field"
        className={cn("absolute inset-0 block h-full w-full", className)}
      />
    </div>
  );
}
