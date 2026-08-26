"use client";

import { useRef } from "react";
import { StillPlaceholder } from "./StillPlaceholder";
import { useInView, usePrefersReducedMotion } from "./motion";

/** Shot 23. COPY IS FINAL — verbatim. */
export const FAILED_LINE =
  "There was no standardized workflow so I spent 2 months making shit videos and not getting paid much cause my workflow was ass.";

/** Where each card lands once the fly-in has rearranged them to the centre. */
const CARDS = [
  { dx: -300, dy: 10, rot: -9, tag: "3 views" },
  { dx: -180, dy: -14, rot: -5, tag: "$0" },
  { dx: -60, dy: 6, rot: -1, tag: "11 views" },
  { dx: 60, dy: -10, rot: 3, tag: "reshoot" },
  { dx: 180, dy: 12, rot: 7, tag: "rejected" },
  { dx: 300, dy: -6, rot: 11, tag: "$0" },
];

const STAGGER = 130; // ms between cards
const COPY_DELAY = CARDS.length * STAGGER + 260; // copy TRAILS the last card

/**
 * Shot 23 — the failed videos fly in left → right and rearrange to the centre.
 * The copy arrives last, trailing behind the final card.
 */
export function FailedVideos({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { once: true, threshold: 0.3 });
  const reduced = usePrefersReducedMotion();
  const on = inView || reduced;

  return (
    <section
      ref={ref}
      className={[
        "relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-white px-6 py-20 text-neutral-900",
        className,
      ].join(" ")}
    >
      {/* the cursed reaction */}
      <div className="absolute right-4 top-16 w-28 rotate-6 md:right-12 md:top-24 md:w-40">
        <StillPlaceholder
          label="cursed reaction meme"
          sub="owner's pick"
          className="aspect-square w-full"
        />
      </div>

      {/* the stage */}
      {/* `--spread` narrows the fan on a phone so the outer cards stay on screen. */}
      <div className="relative h-[300px] w-full [--spread:0.42] md:h-[380px] md:[--spread:0.88]">
        {CARDS.map((c, i) => (
          <div
            key={i}
            className="absolute left-1/2 top-1/2 w-[110px] will-change-transform md:w-[150px]"
            style={{
              transform: on
                ? `translate3d(calc(-50% + (${c.dx}px * var(--spread))), calc(-50% + ${c.dy}px), 0) rotate(${c.rot}deg)`
                : `translate3d(calc(-50% - 90vw), calc(-50% + ${c.dy}px), 0) rotate(-24deg)`,
              opacity: on ? 1 : 0,
              transition: reduced
                ? "none"
                : `transform 900ms cubic-bezier(0.16,1,0.3,1) ${i * STAGGER}ms, opacity 300ms linear ${i * STAGGER}ms`,
            }}
          >
            <div className="rounded-xl border border-neutral-300 bg-neutral-50 p-1.5 shadow-lg">
              <StillPlaceholder
                label="failed video still"
                className="aspect-[9/16] w-full"
              />
              <p className="pb-0.5 pt-1.5 text-center font-mono text-[10px] uppercase tracking-widest text-neutral-400">
                {c.tag}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* the copy, trailing behind the last card */}
      <p
        className="mx-auto mt-10 max-w-3xl text-center text-xl font-semibold leading-snug tracking-tight will-change-transform md:mt-14 md:text-3xl"
        style={{
          opacity: on ? 1 : 0,
          transform: on ? "translate3d(0,0,0)" : "translate3d(-60px,0,0)",
          transition: reduced
            ? "none"
            : `opacity 500ms ease-out ${COPY_DELAY}ms, transform 700ms cubic-bezier(0.16,1,0.3,1) ${COPY_DELAY}ms`,
        }}
      >
        {FAILED_LINE}
      </p>
    </section>
  );
}
