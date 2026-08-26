"use client";

import { useRef } from "react";
import { StillPlaceholder } from "./StillPlaceholder";
import { useInView, usePrefersReducedMotion } from "./motion";

/** Shot 20. COPY IS FINAL — verbatim, typo and swearing included. */
export const INTRUSIVE_LINE =
  "Fuuuuck, why the fuh did I take 30 mins posting a video";

/** Each repeat: horizontal offset (%), rotation (deg), size class, ink strength. */
const REPEATS: { x: number; rot: number; size: string; ink: string }[] = [
  { x: 0, rot: -1.5, size: "text-2xl md:text-4xl", ink: "text-neutral-900" },
  { x: 6, rot: 0.8, size: "text-xl md:text-3xl", ink: "text-neutral-800" },
  { x: 2, rot: -0.6, size: "text-lg md:text-2xl", ink: "text-neutral-700" },
  { x: 10, rot: 1.6, size: "text-base md:text-xl", ink: "text-neutral-600" },
  { x: 4, rot: -1.1, size: "text-sm md:text-lg", ink: "text-neutral-500" },
  { x: 12, rot: 0.5, size: "text-sm md:text-base", ink: "text-neutral-400" },
  { x: 7, rot: -0.4, size: "text-xs md:text-sm", ink: "text-neutral-400" },
  { x: 14, rot: 1.2, size: "text-xs md:text-sm", ink: "text-neutral-300" },
  { x: 9, rot: -0.9, size: "text-[11px] md:text-xs", ink: "text-neutral-300" },
];

/**
 * Shot 20 — the white screen world. The same thought, over and over, fading
 * out as it repeats, with the video that caused it sitting on the right.
 */
export function IntrusiveThought({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { once: true, threshold: 0.15 });
  const reduced = usePrefersReducedMotion();
  const on = inView || reduced;

  return (
    <section
      ref={ref}
      className={[
        "relative flex min-h-screen w-full items-center bg-white px-6 py-20 text-neutral-900 md:px-12",
        className,
      ].join(" ")}
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-10 md:flex-row md:items-center md:gap-16">
        {/* The thought, repeating */}
        <div className="flex w-full flex-col gap-2 md:w-[62%] md:gap-3">
          {REPEATS.map((r, i) => (
            <p
              key={i}
              className={`${r.size} ${r.ink} origin-left font-semibold tracking-tight will-change-transform`}
              style={{
                opacity: on ? 1 : 0,
                transform: on
                  ? `translate3d(${r.x}%, 0, 0) rotate(${r.rot}deg)`
                  : "translate3d(0, 18px, 0)",
                transition: reduced
                  ? "none"
                  : `opacity 420ms ease-out ${i * 130}ms, transform 520ms cubic-bezier(0.22,1,0.36,1) ${i * 130}ms`,
              }}
            >
              {INTRUSIVE_LINE}
            </p>
          ))}
        </div>

        {/* The video that caused it */}
        <div className="w-[62%] max-w-[260px] md:w-[38%] md:max-w-none">
          <div className="rounded-xl border border-neutral-300 bg-neutral-50 p-2 shadow-xl">
            <StillPlaceholder
              label="bad UGC video still"
              sub="9:16 · owner's own footage"
              className="aspect-[9/16] w-full"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
