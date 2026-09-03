"use client";

/**
 * ═══ DIRECTION A — THE SIGNAL ══════════════════════════════════════════════
 *
 * The impulse trace that is already the design system's motif, made live. The
 * spike graph beside each question is a still frame of exactly this line.
 *
 * WHAT THE ANSWERS DO TO IT, and why each mapping is the honest one:
 *   • more videos a month  →  DENSER and TALLER. Frequency and amplitude both
 *     rise with `intensity`, so 300 a month is visibly a busier signal than 10.
 *     That is the brief's requirement stated as physics rather than as decor.
 *   • editing              →  A SECOND HARMONIC at 3x the base frequency. A
 *     second thing is being done to the same video, so the wave gains a second
 *     component rather than getting bigger.
 *   • boosting             →  GLOW (`shadowBlur`). Boosting is the rail where
 *     somebody else's phones are involved; it reads as heat on the line.
 *
 * ═══ THE THREE LAYERS, AND THEIR THREE RATES ═══════════════════════════════
 * 0.1 / 0.3 / 0.7 of the base scroll speed, back to front, each at its own
 * opacity. That is the layered-parallax requirement, done in one canvas
 * instead of three DOM nodes, so it is one composite instead of three.
 *
 * ═══ WHY CANVAS 2D AND NOT CSS, WebGL, OR A LIBRARY ════════════════════════
 * A continuously redrawn waveform is not expressible as a CSS transform of a
 * fixed shape, so CSS is out. WebGL for three polylines is a context, a
 * shader pair and a support matrix bought for nothing. And a library is a
 * dependency for ~90 lines. Canvas 2D is in every browser this product
 * supports, has no fallback matrix, and draws this in well under a frame.
 *
 * ⛔ PROGRESSIVE ENHANCEMENT IS THE DEFAULT, NOT THE PATCH. If there is no 2D
 * context the component renders the SAME static SVG field every other
 * direction falls back to, so a blocked or unsupported canvas is a designed
 * background rather than a blank plate.
 *
 * ⚠️ IT STOPS WHEN NOBODY IS LOOKING. The loop is cancelled on
 * `visibilitychange` to a hidden document, and never starts under
 * `prefers-reduced-motion: reduce` — where exactly one frame is drawn, so the
 * look survives and the motion budget is zero.
 */
import { useEffect, useRef, useState } from "react";

import { FlowBackground } from "../../screens";
import type { FlowBackgroundProps } from "../index";

/** Three layers, back to front: rate, opacity, amplitude scale. */
const LAYERS = [
  { rate: 0.1, alpha: 0.1, scale: 0.55 },
  { rate: 0.3, alpha: 0.14, scale: 0.8 },
  { rate: 0.7, alpha: 0.18, scale: 1 },
] as const;

export function SignalBackground({
  intensity,
  editing,
  boosting,
}: FlowBackgroundProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  /** `true` once we know the canvas cannot draw. Renders the SVG instead. */
  const [unsupported, setUnsupported] = useState(false);

  /*
   * The live inputs are held in a ref, not in the effect's dependency list.
   * Re-creating the rAF loop on every keystroke of a slider would restart the
   * phase and make the line stutter exactly while the visitor is dragging it.
   */
  const dials = useRef({ intensity, editing, boosting });
  dials.current = { intensity, editing, boosting };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setUnsupported(true);
      return;
    }

    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    /*
     * The trace ink is the surface's own decorative hairline and the glow is
     * its one accent, both READ FROM THE STYLESHEET.
     *
     * ⛔ NO HEX FALLBACK. `__tests__/design/no-hardcoded-palette.test.ts` bans
     * naming the lifted Klein anywhere but `--loud-link`, and it is right to:
     * a hex here is a second copy of a token that can move. If a token cannot
     * be resolved (no stylesheet, a test renderer) the canvas falls back to
     * plain white at low alpha, which is a NEUTRAL, not a palette colour.
     */
    const styles = getComputedStyle(canvas);
    const ink =
      styles.getPropertyValue("--loud-hairline").trim() ||
      "rgba(255,255,255,0.16)";
    const accent = styles.getPropertyValue("--loud-link").trim() || ink;

    let raf = 0;
    let width = 0;
    let height = 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (time: number) => {
      const { intensity: i, editing: e, boosting: b } = dials.current;
      ctx.clearRect(0, 0, width, height);
      // 1.2 to 5 cycles across the viewport: the density dial.
      const cycles = 1.2 + i * 3.8;
      const baseAmp = height * (0.06 + i * 0.16);
      // The step is in device-independent px; 6px keeps a 1440 canvas at 240
      // segments, which is smooth at this stroke width and cheap to path.
      const step = 6;

      for (const layer of LAYERS) {
        ctx.beginPath();
        ctx.globalAlpha = layer.alpha;
        ctx.strokeStyle = b > 0 ? accent : ink;
        ctx.lineWidth = 1;
        // Glow is the boosting dial, and it is the ONE expensive operation
        // here, so it is off entirely at zero rather than set to 0.
        ctx.shadowBlur = b > 0 ? 8 * b : 0;
        ctx.shadowColor = accent;

        const phase = (time / 1000) * layer.rate;
        for (let x = 0; x <= width; x += step) {
          const u = x / Math.max(1, width);
          const base = Math.sin((u * cycles + phase) * Math.PI * 2);
          // The second harmonic IS the editing dial. At e = 0 it contributes
          // nothing at all, so the line is a clean sine for somebody who wants
          // no editing.
          const harmonic = e * 0.45 * Math.sin((u * cycles * 3 + phase * 1.7) * Math.PI * 2);
          const y = height * 0.62 - (base + harmonic) * baseAmp * layer.scale;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };

    const tick = (time: number) => {
      draw(time);
      raf = requestAnimationFrame(tick);
    };

    resize();
    if (reduce) {
      // ⛔ ONE FRAME, NO LOOP. The look stays; the motion budget is zero.
      draw(0);
    } else {
      // `will-change` is added for the life of the loop and removed with it,
      // so it never outlives the animation it is a hint for.
      canvas.style.willChange = "transform";
      raf = requestAnimationFrame(tick);
    }

    const onResize = () => {
      resize();
      if (reduce) draw(0);
    };
    const onVisibility = () => {
      if (reduce) return;
      cancelAnimationFrame(raf);
      // ⚠️ Nothing renders while the tab is hidden. A background tab painting
      // a waveform is pure battery.
      if (!document.hidden) raf = requestAnimationFrame(tick);
    };

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      canvas.style.willChange = "";
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  if (unsupported) {
    return <FlowBackground intensity={intensity} />;
  }

  return (
    <div
      data-flow-field="signal"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <canvas ref={ref} className="h-full w-full" />
    </div>
  );
}
