"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { useInView, usePrefersReducedMotion } from "./motion";

/**
 * A continuously scrolling strip. Transform-only (never left/top), rAF is
 * cancelled on unmount, and the loop is skipped entirely while the strip is
 * off-screen or the user asked for reduced motion.
 *
 * `children` are rendered TWICE — the second copy is what makes the wrap
 * seamless — so keep them cheap and side-effect free.
 */
export function Marquee({
  axis = "x",
  speed = 40,
  reverse = false,
  paused = false,
  className = "",
  trackClassName = "",
  children,
}: {
  axis?: "x" | "y";
  /** px per second. */
  speed?: number;
  reverse?: boolean;
  /** External stop — the testimonial wall freezes every row on card open. */
  paused?: boolean;
  className?: string;
  trackClassName?: string;
  children: React.ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(0);
  const halfRef = useRef(0);
  const rafRef = useRef(0);
  const inView = useInView(hostRef);
  const reduced = usePrefersReducedMotion();

  // Measure one copy of the content so the wrap is exact.
  useLayoutEffect(() => {
    const measure = () => {
      const t = trackRef.current;
      if (!t) return;
      halfRef.current = (axis === "x" ? t.scrollWidth : t.scrollHeight) / 2;
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [axis, children]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    const apply = () => {
      const o = offsetRef.current;
      const half = halfRef.current;
      const v = reverse ? o - half : -o;
      track.style.transform =
        axis === "x" ? `translate3d(${v}px,0,0)` : `translate3d(0,${v}px,0)`;
    };

    if (reduced || paused || !inView) {
      apply();
      return;
    }

    let last = 0;
    const step = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      const half = halfRef.current;
      if (half > 0) {
        offsetRef.current = (offsetRef.current + speed * dt) % half;
        apply();
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafRef.current);
  }, [axis, speed, reverse, paused, inView, reduced]);

  const dir = axis === "x" ? "flex-row" : "flex-col";

  return (
    <div ref={hostRef} className={`overflow-hidden ${className}`}>
      <div
        ref={trackRef}
        className={`flex will-change-transform ${axis === "x" ? "flex-row" : "flex-col"}`}
      >
        {/* Two IDENTICAL halves. ⚠️ No `gap` on the track — a gap between the
            halves would not be part of either half, so the wrap distance would
            be off by half a gap and the loop would visibly jump. Spacing lives
            on the items themselves (margin/padding). */}
        <div className={`flex shrink-0 ${dir} ${trackClassName}`}>{children}</div>
        <div aria-hidden className={`flex shrink-0 ${dir} ${trackClassName}`}>
          {children}
        </div>
      </div>
    </div>
  );
}
