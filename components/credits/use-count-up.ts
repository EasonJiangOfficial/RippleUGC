"use client";

/**
 * Tween a credit figure from the number that was on screen to the number the
 * server just sent. Owner, 2026-09-06: *"there should be an animation of the
 * number of credits going down"*.
 *
 * ═══ WHAT IT WILL NOT DO ═══════════════════════════════════════════════════
 * This is a MONEY readout, so the animation is constrained far harder than a
 * decorative counter would be:
 *
 *  • NO INVENTED FIGURE. Every value it returns is between the two the server
 *    actually sent, clamped to those endpoints — so there is no overshoot, no
 *    negative, and no bounce past the target that a creator could read as their
 *    real balance for two frames.
 *  • IT LANDS EXACTLY. The final frame returns `target` ITSELF, never a rounded
 *    approximation of it, so `498.5` finishes at `498.5` and not at `498`.
 *  • IT TICKS IN HALVES. Credits are half-credit multiples (rate table v3
 *    prices a boosted post at 0.5 per platform), so intermediates are snapped
 *    to 0.5. A figure like `499.2734` is not a balance anything could ever
 *    hold, and rendering one — even for 16ms — is the readout telling a
 *    plausible lie.
 *  • IT NEVER ANIMATES THE FIRST PAINT. `null` means "no figure a moment ago":
 *    the fetch had not landed, or the surface just mounted. Counting 0 → 500 on
 *    every page load is noise, not information, so a `null` origin SNAPS.
 *  • `prefers-reduced-motion: reduce` SNAPS, with no tween at all.
 *
 * `null` in, `null` out — the hook has nothing to say about a balance that does
 * not exist, and it never coerces one to 0. That is the same fail-quiet rule
 * `useCreditBalance` is built on, kept intact through the display layer.
 */
import { useEffect, useRef, useState } from "react";

const DURATION_MS = 600;
/** The smallest amount that can really be charged. See the header. */
const STEP = 0.5;

export function useCountUp(
  target: number | null,
  durationMs: number = DURATION_MS,
): number | null {
  const [shown, setShown] = useState<number | null>(target);
  /** The last value actually PAINTED — where a new tween starts from, so an
   *  animation interrupted by a second spend continues from what the eye sees
   *  rather than jumping back to the figure before it. */
  const shownRef = useRef<number | null>(target);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    const from = shownRef.current;

    // Nothing to tween: no figure now, no figure a moment ago (first paint), or
    // the balance did not move.
    if (target === null || from === null || from === target) {
      shownRef.current = target;
      setShown(target);
      return;
    }

    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || durationMs <= 0) {
      shownRef.current = target;
      setShown(target);
      return;
    }

    // The only two numbers the server vouched for. Every frame stays inside
    // them, whatever the easing curve is ever changed to.
    const lo = Math.min(from, target);
    const hi = Math.max(from, target);
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const next =
        t >= 1
          ? // EXACTLY the server's figure — not a rounded stand-in for it.
            target
          : Math.min(
              hi,
              Math.max(lo, Math.round((from + (target - from) * (1 - (1 - t) ** 3)) / STEP) * STEP),
            );
      shownRef.current = next;
      setShown(next);
      frameRef.current = t < 1 ? requestAnimationFrame(tick) : null;
    };

    frameRef.current = requestAnimationFrame(tick);
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      // `shownRef` is deliberately LEFT where it is — see its docblock.
    };
  }, [target, durationMs]);

  return shown;
}
