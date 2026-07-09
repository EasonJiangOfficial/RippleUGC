"use client";

/**
 * A DEPTH numeral that counts up on first in-view via a motion-value spring.
 * Layout can never shift: the final text reserves the width invisibly
 * (tabular-nums in the parent), and the live count paints in an absolute
 * overlay. Screen readers always get the final value (aria-label); reduced
 * motion and no-JS render it immediately.
 */

import { useEffect, useRef, useState } from "react";
import {
  animate,
  motion,
  useInView,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "framer-motion";

export type NumeralFormat = "int" | "usd";

interface DepthNumeralProps {
  /** Numeric target, animated from 0. */
  value: number;
  /** Exact final text (matches lib/pricing-display formatting). */
  text: string;
  format: NumeralFormat;
}

/** Must match lib/pricing-display's formatUSD: "$23,625", whole dollars. */
function formatValue(v: number, format: NumeralFormat): string {
  const n = Math.round(v);
  return format === "usd" ? `$${n.toLocaleString("en-US")}` : String(n);
}

export function DepthNumeral({ value, text, format }: DepthNumeralProps) {
  const ref = useRef<HTMLSpanElement>(null);
  // Trigger on the first visible pixel so the resting final text (the no-JS
  // and pre-hydration state) is never seen flashing back to zero on screen.
  const inView = useInView(ref, { once: true });
  const reduced = useReducedMotion() ?? false;
  const [running, setRunning] = useState(false);
  const mv = useMotionValue(0);
  const display = useTransform(mv, (v) => formatValue(v, format));

  // The effect must survive StrictMode's mount-cleanup-mount cycle: each run
  // simply (re)starts the spring from the motion value's current position,
  // and cleanup stops it. No one-shot phase gate (that would stay consumed
  // after the dev-mode double fire and freeze the count at zero).
  useEffect(() => {
    if (!inView || reduced) return;
    setRunning(true);
    const controls = animate(mv, value, {
      type: "spring",
      stiffness: 48,
      damping: 17,
      restDelta: 0.4,
      onComplete: () => setRunning(false),
    });
    return () => controls.stop();
  }, [inView, reduced, mv, value]);

  return (
    <span ref={ref} className="relative inline-block">
      {/* Screen readers get the final value; the count is presentational
          (aria-label is prohibited on a role-less span, hence sr-only). */}
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="invisible">
        {text}
      </span>
      <span aria-hidden="true" className="absolute inset-0 text-left">
        {running ? <motion.span>{display}</motion.span> : text}
      </span>
    </span>
  );
}
