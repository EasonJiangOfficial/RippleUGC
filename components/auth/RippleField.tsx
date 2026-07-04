"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * RippleField — dark decorative panel for auth pages (rikai-inspired).
 *
 * Fixed near-black canvas with a subtle dot grid, smooth expanding rings at
 * 60fps, and slow SVG contour strokes. Contrasts with the light form column.
 * CSP-safe: bundled client canvas/SVG only.
 */
interface Ripple {
  x: number;
  y: number;
  born: number;
  life: number;
  maxRadius: number;
}

interface PulseRing {
  x: number;
  y: number;
  born: number;
  life: number;
  maxScale: number;
}

const PIXEL = 4;
const SPAWN_INTERVAL_MS = 650;
const POINTER_THROTTLE_MS = 48;
const MAX_RIPPLES = 52;
const FIELD_BG = "#080a0f";
const FIELD_BG_ALT = "#0c1018";

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function pulseEase(t: number): number {
  if (t < 0.12) return t / 0.12;
  return 1 - Math.pow((t - 0.12) / 0.88, 2.2);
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
  if (!m) return "56, 132, 255";
  return `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}`;
}

function buildContourPaths(w: number, h: number): string {
  const cx = w * 0.74;
  const cy = h * 0.46;
  const stroke = "rgba(148, 163, 184, 0.07)";
  let paths = "";
  for (let r = 40; r < Math.max(w, h); r += 44) {
    let d = "M";
    for (let deg = 0; deg <= 360; deg += 8) {
      const rad = (deg * Math.PI) / 180;
      const wobble =
        12 * Math.sin(0.05 * deg + 0.01 * r) +
        7 * Math.cos(0.11 * deg);
      const x = cx + Math.cos(rad) * (r + wobble);
      const y = cy + Math.sin(rad) * (r + wobble) * 0.82;
      d += `${deg === 0 ? "" : "L"}${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    d += "Z";
    paths += `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1"/>`;
  }
  return paths;
}

export function RippleField({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = svgRef.current;
    const paintContours = () => {
      if (!svg) return;
      const w = svg.clientWidth || 1;
      const h = svg.clientHeight || 1;
      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      svg.innerHTML = buildContourPaths(w, h);
    };
    paintContours();
    window.addEventListener("resize", paintContours);
    return () => window.removeEventListener("resize", paintContours);
  }, []);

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
    let rippleRgb = readRippleRgb();

    const resize = () => {
      rippleRgb = readRippleRgb();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const drawBackground = () => {
      const grad = c.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, FIELD_BG);
      grad.addColorStop(1, FIELD_BG_ALT);
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);

      const cols = Math.ceil(w / PIXEL);
      const rows = Math.ceil(h / PIXEL);
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          if ((gx + gy) % 2 !== 0) continue;
          c.fillStyle = "rgba(148, 163, 184, 0.055)";
          c.fillRect(gx * PIXEL, gy * PIXEL, 1, 1);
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
      if (radius <= 0 || alpha <= 0.015) return;
      const minR = Math.max(0, radius - thick);
      const maxR = radius + thick * 0.45;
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
          if (a < 0.03) continue;
          c.fillStyle = `rgba(${rippleRgb}, ${a})`;
          c.fillRect(gx * PIXEL, gy * PIXEL, PIXEL - 1, PIXEL - 1);
        }
      }
    };

    const drawSmoothRing = (
      cx: number,
      cy: number,
      radius: number,
      alpha: number,
      lineWidth: number,
    ) => {
      if (radius <= 0 || alpha <= 0.01) return;
      c.beginPath();
      c.arc(cx, cy, radius, 0, Math.PI * 2);
      c.strokeStyle = `rgba(${rippleRgb}, ${alpha})`;
      c.lineWidth = lineWidth;
      c.stroke();
    };

    const prefersReduced =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ??
      false;

    if (prefersReduced) {
      const paintStatic = () => {
        resize();
        drawBackground();
        const minDim = Math.max(1, Math.min(w, h));
        drawSmoothRing(w * 0.5, h * 0.45, minDim * 0.14, 0.22, 1);
        drawSmoothRing(w * 0.35, h * 0.6, minDim * 0.1, 0.14, 1);
      };
      paintStatic();
      window.addEventListener("resize", paintStatic);
      return () => window.removeEventListener("resize", paintStatic);
    }

    const ripples: Ripple[] = [];
    const pulses: PulseRing[] = [];

    const spawnPulse = (x: number, y: number) => {
      pulses.push({
        x,
        y,
        born: performance.now(),
        life: 4500 + Math.random() * 800,
        maxScale: 0.55 + Math.random() * 0.35,
      });
      if (pulses.length > 8) pulses.shift();
    };

    const spawn = (x: number, y: number, big: boolean) => {
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      const minDim = Math.max(1, Math.min(w, h));
      ripples.push({
        x,
        y,
        born: performance.now(),
        life: big ? 2200 : 1600 + Math.random() * 600,
        maxRadius: minDim * (big ? 0.3 : 0.07 + Math.random() * 0.11),
      });
    };

    const spawnRandom = () => {
      spawn(
        w * (0.08 + Math.random() * 0.84),
        h * (0.08 + Math.random() * 0.84),
        false,
      );
    };

    for (let i = 0; i < 4; i++) spawnRandom();
    spawnPulse(w * 0.55, h * 0.48);
    spawnPulse(w * 0.62, h * 0.52);

    let raf = 0;
    let running = true;
    let inView = true;
    let lastPulseSpawn = performance.now();

    const frame = (now: number) => {
      if (!running) return;
      if (!inView || document.hidden) {
        raf = requestAnimationFrame(frame);
        return;
      }

      drawBackground();

      if (now - lastPulseSpawn > 1600) {
        lastPulseSpawn = now;
        spawnPulse(
          w * (0.35 + Math.random() * 0.45),
          h * (0.3 + Math.random() * 0.45),
        );
      }

      const baseRing = Math.min(w, h) * 0.11;
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        const t = (now - p.born) / p.life;
        if (t >= 1) {
          pulses.splice(i, 1);
          continue;
        }
        const eased = pulseEase(t);
        const radius = baseRing * (0.85 + eased * p.maxScale * 3.2);
        const alpha = (1 - t) * 0.28 * eased;
        drawSmoothRing(p.x, p.y, radius, alpha, 1);
        drawSmoothRing(p.x, p.y, radius * 0.92, alpha * 0.45, 0.5);
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        const t = (now - r.born) / r.life;
        if (t >= 1) {
          ripples.splice(i, 1);
          continue;
        }
        const radius = easeOutCubic(t) * r.maxRadius;
        const fade = (1 - t) * (1 - t);
        drawPixelRing(r.x, r.y, radius, fade * 0.55, PIXEL * 1.25);
        drawPixelRing(r.x, r.y, radius * 0.72, fade * 0.22, PIXEL * 0.9);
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
      const ts = performance.now();
      if (ts - lastPointerSpawn < POINTER_THROTTLE_MS) return;
      lastPointerSpawn = ts;
      const [x, y] = toLocal(e);
      spawn(x, y, false);
    };
    const onPointerDown = (e: PointerEvent) => {
      const [x, y] = toLocal(e);
      spawn(x, y, true);
      spawnPulse(x, y);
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
      className={cn("relative h-full w-full overflow-hidden", className)}
      style={{ backgroundColor: FIELD_BG }}
    >
      <svg
        ref={svgRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-50"
        preserveAspectRatio="none"
      />
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-testid="ripple-field"
        className="absolute inset-0 block h-full w-full"
      />
    </div>
  );
}
