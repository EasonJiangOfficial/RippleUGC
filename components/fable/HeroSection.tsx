"use client";

import { useRef } from "react";
import Link from "next/link";
import { motion, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { HeroCanvasLoader } from "./HeroCanvasLoader";

/**
 * S1 - Liquid Aurora. Full-viewport water shader; copy sits left on the
 * 12-col grid (cols 1-7), slightly below center. The right and lower field
 * is open water on purpose. Text renders server-side immediately; the canvas
 * fades in underneath it.
 *
 * Scroll-out: the headline drifts up and fades slightly ahead of the copy
 * (the water's darken/tilt lives in HeroCanvas), so hero -> grind is one
 * composed exit. Transform/opacity only; reduced motion opts out entirely.
 */
export function HeroSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const reduced = useReducedMotion() ?? false;
  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start start", "end start"],
  });
  // Reduced motion collapses every range to a constant instead of dropping
  // the style prop: the initial render then matches SSR exactly (no
  // hydration mismatch) and nothing ever moves.
  const headY = useTransform(scrollYProgress, [0, 1], reduced ? [0, 0] : [0, -110]);
  const headOpacity = useTransform(
    scrollYProgress,
    [0.02, 0.5],
    reduced ? [1, 1] : [1, 0],
  );
  const copyY = useTransform(scrollYProgress, [0, 1], reduced ? [0, 0] : [0, -55]);
  const copyOpacity = useTransform(
    scrollYProgress,
    [0.12, 0.62],
    reduced ? [1, 1] : [1, 0],
  );

  return (
    <section ref={sectionRef} className="relative min-h-[100dvh] overflow-hidden">
      <HeroCanvasLoader className="absolute inset-0" />

      {/* Barely-there moon-glow at the horizon: balances the upper-right ink
          void without competing with the headline. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute z-[1]"
        style={{
          right: "-10%",
          top: "22%",
          width: "58%",
          height: "30%",
          background:
            "radial-gradient(ellipse 52% 46% at 62% 55%, rgba(158,190,222,0.12), rgba(158,190,222,0) 72%)",
        }}
      />
      {/* Soft scrim under the copy column so the subtext holds AA when the
          brightest water glow drifts beneath it. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute z-[2]"
        style={{
          left: "-8%",
          top: "26%",
          width: "72%",
          height: "62%",
          background:
            "radial-gradient(ellipse 64% 54% at 36% 52%, rgba(5,7,14,0.88), rgba(5,7,14,0) 74%)",
        }}
      />

      <div className="pointer-events-none relative z-10 mx-auto grid min-h-[100dvh] w-full max-w-[1400px] grid-cols-12 items-center px-5 md:px-10">
        {/* md gets 10 cols so the 2-line headline never wraps to 3 at 768;
            lg returns to the 8-col composition (copy on cols 1-8, open water
            right). */}
        <div className="col-span-12 pt-[12vh] md:col-span-10 lg:col-span-8">
          <motion.h1
            style={{ y: headY, opacity: headOpacity }}
            className="fable-display text-[clamp(1.9rem,5.2vw,4.8rem)] font-extrabold leading-[1.04] tracking-tight text-[#EEF2F7]"
          >
            Film the video.
            <br />
            We do <em className="italic text-[#4AE8C8]">the rest.</em>
          </motion.h1>
          <motion.div style={{ y: copyY, opacity: copyOpacity }}>
            <p className="mt-6 max-w-[42ch] text-base font-light leading-relaxed text-[#8A94A8] md:text-lg">
              RippleUGC schedules, posts, warms up and tracks your accounts, so
              your hours go to filming, not managing.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <Link
                href="/register"
                className="pointer-events-auto rounded-full bg-[#4AE8C8] px-7 py-3.5 text-base font-medium text-[#05070E] transition-transform hover:-translate-y-0.5 active:scale-[0.98]"
              >
                Start free
              </Link>
              <Link
                href="/pricing"
                className="pointer-events-auto rounded-full border border-[color-mix(in_srgb,var(--loud-text)_15%,transparent)] px-7 py-3.5 text-base text-[#EEF2F7] transition-colors hover:border-[#4AE8C8]/60 hover:text-[#4AE8C8]"
              >
                See pricing
              </Link>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
