"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * RippleField — light decorative panel for auth pages.
 *
 * Off-white canvas with soft concentric water rings, slow expansion, and
 * visible contour lines. CSP-safe: bundled client canvas/SVG only.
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

const SPAWN_INTERVAL_MS = 3400;
const POINTER_THROTTLE_MS = 200;
const MAX_RIPPLES = 9;
const FIELD_BG = "#fafafa";
const FIELD_BG_ALT = "#f4f5f7";

function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}

function pulseEase(t: number): number {
  if (t < 0.18) return t / 0.18;
  return 1 - Math.pow((t - 0.18) / 0.82, 2.4);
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

function buildContourPaths(w: number, h: number): string {
  const cx = w * 0.68;
  const cy = h * 0.42;
  const stroke = "rgba(59, 130, 246, 0.12)";
  let paths = "";
  for (let r = 56; r < Math.max(w, h); r += 52) {
    let d = "M";
    for (let deg = 0; deg <= 360; deg += 6) {
      const rad = (deg * Math.PI) / 180;
      const wobble =
        8 * Math.sin(0.04 * deg + 0.008 * r) +
        5 * Math.cos(0.09 * deg);
      const x = cx + Math.cos(rad) * (r + wobble);
      const y = cy + Math.sin(rad) * (r + wobble) * 0.84;
      d += `${deg === 0 ? "" : "L"}${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    d += "Z";
    paths += `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.4"/>`;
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
      const grad = c.createLinearGradient(0, 0, w * 0.35, h);
      grad.addColorStop(0, FIELD_BG);
      grad.addColorStop(1, FIELD_BG_ALT);
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);

      const glow = c.createRadialGradient(
        w * 0.62,
        h * 0.38,
        0,
        w * 0.62,
        h * 0.38,
        Math.max(w, h) * 0.55,
      );
      glow.addColorStop(0, "rgba(59, 130, 246, 0.11)");
      glow.addColorStop(0.45, "rgba(59, 130, 246, 0.04)");
      glow.addColorStop(1, "rgba(59, 130, 246, 0)");
      c.fillStyle = glow;
      c.fillRect(0, 0, w, h);
    };

    const drawWaterRing = (
      cx: number,
      cy: number,
      radius: number,
      intensity: number,
    ) => {
      if (radius <= 0 || intensity <= 0.008) return;

      const layers = [
        { offset: 0, width: 3.25, alpha: intensity * 0.72 },
        { offset: -2.5, width: 1.85, alpha: intensity * 0.4 },
        { offset: 4, width: 7, alpha: intensity * 0.18 },
      ];

      c.lineCap = "round";
      for (const layer of layers) {
        c.beginPath();
        c.arc(cx, cy, Math.max(0, radius + layer.offset), 0, Math.PI * 2);
        c.strokeStyle = `rgba(${rippleRgb}, ${layer.alpha})`;
        c.lineWidth = layer.width;
        c.stroke();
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
        drawWaterRing(w * 0.58, h * 0.44, minDim * 0.16, 0.78);
        drawWaterRing(w * 0.42, h * 0.58, minDim * 0.11, 0.58);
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
        life: 9000 + Math.random() * 2000,
        maxScale: 0.42 + Math.random() * 0.28,
      });
      if (pulses.length > 4) pulses.shift();
    };

    const spawn = (x: number, y: number, big: boolean) => {
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      const minDim = Math.max(1, Math.min(w, h));
      ripples.push({
        x,
        y,
        born: performance.now(),
        life: big ? 9200 : 6200 + Math.random() * 1800,
        maxRadius: minDim * (big ? 0.22 : 0.045 + Math.random() * 0.07),
      });
    };

    const spawnRandom = () => {
      spawn(
        w * (0.12 + Math.random() * 0.76),
        h * (0.12 + Math.random() * 0.76),
        false,
      );
    };

    spawnRandom();
    spawnRandom();
    spawnPulse(w * 0.58, h * 0.46);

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

      if (now - lastPulseSpawn > 6200) {
        lastPulseSpawn = now;
        spawnPulse(
          w * (0.38 + Math.random() * 0.38),
          h * (0.28 + Math.random() * 0.44),
        );
      }

      const baseRing = Math.min(w, h) * 0.09;
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        const t = (now - p.born) / p.life;
        if (t >= 1) {
          pulses.splice(i, 1);
          continue;
        }
        const eased = pulseEase(t);
        const radius = baseRing * (0.9 + eased * p.maxScale * 2.8);
        const alpha = (1 - t) * 0.65 * eased;
        drawWaterRing(p.x, p.y, radius, alpha);
        drawWaterRing(p.x, p.y, radius * 0.94, alpha * 0.75);
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        const t = (now - r.born) / r.life;
        if (t >= 1) {
          ripples.splice(i, 1);
          continue;
        }
        const radius = easeOutQuart(t) * r.maxRadius;
        const fade = Math.pow(1 - t, 1.6);
        drawWaterRing(r.x, r.y, radius, fade * 0.95);
        if (t < 0.35) {
          drawWaterRing(r.x, r.y, radius * 0.72, fade * 0.45);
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
        className="pointer-events-none absolute inset-0 h-full w-full opacity-90"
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
