"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * RippleField — pixel-grid water panel for the auth pages.
 *
 * V2.1: the field is a DISPLAY SURFACE — the near-black instrument fill
 * `--loud` (#0C1428) with the wave train in `--loud-link`, the lifted Klein
 * that is readable on it (#7C96FF, 6.69:1). Both are fixed, in both themes:
 * "an instrument screen does not change with the room lights" (visual
 * spec § Color tokens). This also closes a real Night defect —
 * the field used to read `--color-primary` onto a hardcoded WHITE ground, so
 * the dark auth pages showed a blinding white panel next to a near-black form
 * column. Nothing here is brand-themed: no auth route mounts a
 * BrandThemeInjector (`/community/login` is the layout's public-route escape
 * hatch, which returns children before the injector).
 *
 * Physically-inspired ripples on that field: every disturbance spawns an
 * expanding wave PACKET — a bright crest followed by a trailing train of
 * rings (a cosine under an asymmetric gaussian envelope) — that travels at
 * constant speed, widens as it disperses, and loses energy to damping plus
 * geometric spreading (1/√distance). Ripples end by FADING below visibility,
 * never by hitting a radius cap, and each drop's energy/speed/wavelength is
 * randomized so every ripple reaches its own irregular size. Two faint
 * ambient plane waves keep the surface moving between drops.
 *
 * CSP-safe: bundled client canvas only.
 */
interface Drop {
  cx: number; // grid cells
  cy: number;
  born: number; // ms timestamp; may sit in the future (delayed rebound splash)
  amp: number; // initial crest energy
  speed: number; // cells per ms — ripples travel at ~constant speed
  wavelength: number; // cells between successive rings
  sigma: number; // leading envelope width (cells) before dispersion
  damp: number; // 1/ms exponential energy decay
}

type DropKind = "dot" | "drop" | "splash";

const PIXEL = 8;
const GAP = 1;
const MAX_DROPS = 14;
const POINTER_THROTTLE_MS = 160;
/**
 * The field ground. Was a hardcoded `#ffffff`, which painted a WHITE panel
 * beside the dark auth column in the dark theme — the one surface in the app
 * that did not flip. Read from the token instead, next to `--color-primary`,
 * which this file already reads the same way.
 *
 * ponytail: read once per resize, not per frame (getComputedStyle in a
 * requestAnimationFrame loop is a layout read every 16ms). Re-read is driven by
 * a MutationObserver on the `<html>` class list instead. That is not a
 * convenience for a theme toggle — it is the correctness fix for a MOUNT RACE:
 * ThemeProvider adds the `dark` class in its own effect, which lands AFTER this
 * canvas mounts, so a single read at mount returned the LIGHT `--surface`
 * (#f8f9fa) and painted a white slab beside the dark auth form forever. Any
 * later class change (theme flip) repaints through the same path.
 */
const FIELD_BG_FALLBACK = "#ffffff";

function readFieldBg(): string {
  return (
    getComputedStyle(document.documentElement)
      .getPropertyValue("--surface")
      .trim() || FIELD_BG_FALLBACK
  );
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

/** A crest below this height is invisible — the fade-out death threshold. */
const MIN_VISIBLE = 0.012;
const HEIGHT_GAIN = 0.6;
const TWO_PI = Math.PI * 2;

function makeDrop(cx: number, cy: number, kind: DropKind, born: number): Drop {
  const r = Math.random;
  if (kind === "dot") {
    // Pointer trail / rebound droplet: small, dies quickly.
    return {
      cx, cy, born,
      amp: 0.3 + r() * 0.2,
      speed: 0.008 + r() * 0.003,
      wavelength: 3 + r(),
      sigma: 1.1 + r() * 0.4,
      damp: 0.0008 + r() * 0.0003,
    };
  }
  if (kind === "splash") {
    // Click / occasional heavy drop: long-lived, wide rings.
    return {
      cx, cy, born,
      amp: 1.5 + r() * 0.6,
      speed: 0.011 + r() * 0.003,
      wavelength: 5.5 + r() * 1.5,
      sigma: 1.8 + r() * 0.6,
      damp: 0.0002 + r() * 0.0001,
    };
  }
  // Ambient raindrop: mid energy with wide variance → irregular final sizes.
  return {
    cx, cy, born,
    amp: 0.65 + r() * 0.6,
    speed: 0.009 + r() * 0.004,
    wavelength: 3.6 + r() * 2.4,
    sigma: 1.3 + r() * 0.7,
    damp: 0.00026 + r() * 0.00024,
  };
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
    let fieldBg = readFieldBg();
    let height: Float32Array = new Float32Array(0);

    const resize = () => {
      rippleRgb = readRippleRgb();
      fieldBg = readFieldBg();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.max(1, Math.ceil(w / PIXEL));
      rows = Math.max(1, Math.ceil(h / PIXEL));
      height = new Float32Array(cols * rows);
    };
    resize();

    /**
     * Add one drop's wave packet into the height field. Returns false once
     * the packet has faded below visibility (the drop is then discarded) —
     * ripples die by losing energy, never by reaching a size limit.
     */
    const addDropWaves = (drop: Drop, now: number): boolean => {
      const age = now - drop.born;
      if (age <= 0) return true; // delayed rebound splash — not on the surface yet
      const r = drop.speed * age;
      const energy = drop.amp * Math.exp(-drop.damp * age);
      if (energy / Math.sqrt(Math.max(r, 1)) < MIN_VISIBLE) return false;

      const sigmaLead = drop.sigma + r * 0.05; // dispersion widens the packet as it travels
      const sigmaTrail = sigmaLead * 2.2; // trailing ring train behind the crest
      const rOuter = r + sigmaLead * 2.5;
      const rInner = Math.max(0, r - sigmaTrail * 2.6);

      const minX = Math.max(0, Math.floor(drop.cx - rOuter));
      const maxX = Math.min(cols - 1, Math.ceil(drop.cx + rOuter));
      const minY = Math.max(0, Math.floor(drop.cy - rOuter));
      const maxY = Math.min(rows - 1, Math.ceil(drop.cy + rOuter));
      if (minX > maxX || minY > maxY) return true; // fully off-grid, still alive

      const twoLead = 2 * sigmaLead * sigmaLead;
      const twoTrail = 2 * sigmaTrail * sigmaTrail;

      for (let gy = minY; gy <= maxY; gy++) {
        for (let gx = minX; gx <= maxX; gx++) {
          const dx = gx + 0.5 - drop.cx;
          const dy = gy + 0.5 - drop.cy;
          const d = Math.hypot(dx, dy);
          if (d < rInner || d > rOuter) continue;
          const x = d - r; // signed distance from the crest
          const envelope = Math.exp(-(x * x) / (x >= 0 ? twoLead : twoTrail));
          if (envelope < 0.02) continue;
          height[gy * cols + gx] +=
            (energy * envelope * Math.cos((TWO_PI * x) / drop.wavelength)) /
            Math.sqrt(Math.max(d, 1));
        }
      }
      return true;
    };

    const drawBackground = () => {
      c.fillStyle = fieldBg;
      c.fillRect(0, 0, w, h);
    };

    /**
     * Render the pixel grid from the height field. Crests brighten toward
     * lifted Klein; troughs dip below the resting checker so waves read as
     * real water. Two faint ambient plane waves add continuous surface motion.
     */
    const drawPixelField = (now: number) => {
      const cell = PIXEL - GAP;
      const t1 = now * 0.0011;
      const t2 = now * 0.00085;
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const idx = gy * cols + gx;
          const base = 0.05 + ((gx + gy) % 2) * 0.02;
          const ambient =
            0.032 * Math.sin(gx * 0.32 + gy * 0.21 + t1) +
            0.026 * Math.sin(gx * -0.24 + gy * 0.37 + t2 + 1.7);
          const alpha = Math.min(
            0.95,
            Math.max(0.012, base + ambient + height[idx] * HEIGHT_GAIN),
          );
          c.fillStyle = `rgba(${rippleRgb}, ${alpha})`;
          c.fillRect(gx * PIXEL, gy * PIXEL, cell, cell);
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
        // A frozen instant of three mid-life ripples (no animation).
        const t = 3000;
        const staticDrops = [
          makeDrop(cols * 0.58, rows * 0.42, "splash", t - 2600),
          makeDrop(cols * 0.32, rows * 0.66, "drop", t - 1700),
          makeDrop(cols * 0.74, rows * 0.72, "drop", t - 900),
        ];
        height.fill(0);
        for (const drop of staticDrops) addDropWaves(drop, t);
        drawPixelField(0);
      };
      paintStatic();
      window.addEventListener("resize", paintStatic);
      const themeObserver = new MutationObserver(paintStatic);
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      return () => {
        themeObserver.disconnect();
        window.removeEventListener("resize", paintStatic);
      };
    }

    const drops: Drop[] = [];

    const spawn = (drop: Drop) => {
      drops.push(drop);
      if (drops.length > MAX_DROPS) drops.shift();
    };

    const toCell = (x: number, y: number): [number, number] => [
      x / PIXEL,
      y / PIXEL,
    ];

    const spawnRandom = () => {
      const now = performance.now();
      const cx = cols * (0.1 + Math.random() * 0.8);
      const cy = rows * (0.1 + Math.random() * 0.8);
      spawn(makeDrop(cx, cy, Math.random() > 0.7 ? "splash" : "drop", now));
      // Real raindrops often rebound: a smaller follow-up ring, slightly later.
      if (Math.random() < 0.3) {
        spawn(makeDrop(cx, cy, "dot", now + 320 + Math.random() * 300));
      }
    };

    // Seed the surface so it's alive on first paint.
    const seedNow = performance.now();
    spawn(makeDrop(cols * 0.58, rows * 0.44, "splash", seedNow - 1800));
    spawn(makeDrop(cols * 0.3, rows * 0.68, "drop", seedNow - 900));
    spawn(makeDrop(cols * 0.76, rows * 0.24, "drop", seedNow - 200));

    let raf = 0;
    let running = true;
    let inView = true;

    const frame = (now: number) => {
      if (!running) return;
      if (!inView || document.hidden) {
        raf = requestAnimationFrame(frame);
        return;
      }

      height.fill(0);
      for (let i = drops.length - 1; i >= 0; i--) {
        if (!addDropWaves(drops[i], now)) drops.splice(i, 1);
      }
      drawBackground();
      drawPixelField(now);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // Irregular rainfall: randomized gaps instead of a fixed interval.
    let spawnTimer = 0;
    const scheduleSpawn = () => {
      spawnTimer = window.setTimeout(() => {
        if (inView && !document.hidden) spawnRandom();
        scheduleSpawn();
      }, 1600 + Math.random() * 2600);
    };
    scheduleSpawn();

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
      const [cx, cy] = toCell(x, y);
      spawn(makeDrop(cx, cy, "dot", ts));
    };
    const onPointerDown = (e: PointerEvent) => {
      const now = performance.now();
      const [x, y] = toLocal(e);
      const [cx, cy] = toCell(x, y);
      spawn(makeDrop(cx, cy, "splash", now));
      if (Math.random() < 0.5) {
        spawn(makeDrop(cx, cy, "dot", now + 350));
      }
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

    // The theme class lands on <html> after this canvas mounts; re-read the
    // tokens whenever it changes so the next frame paints the right ground.
    const readTheme = () => {
      rippleRgb = readRippleRgb();
      fieldBg = readFieldBg();
    };
    const themeObserver = new MutationObserver(readTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      running = false;
      themeObserver.disconnect();
      cancelAnimationFrame(raf);
      window.clearTimeout(spawnTimer);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerdown", onPointerDown);
      observer?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-[var(--surface)]"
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
