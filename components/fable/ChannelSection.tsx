"use client";

/**
 * S3 - THE CHANNEL: your week, rerouted. A sticky-pinned horizontal pan
 * (position:sticky + useScroll + useTransform, section top pinned at
 * viewport top). Four panels slide past as one stream, linked by a thin
 * animated SVG current line whose draw progress follows the scroll.
 *
 * Mobile / reduced motion: a plain vertical stack, canvases triggered by
 * intersection (the canvas component handles that itself).
 */

import { useEffect, useRef, useState } from "react";
import {
  motion,
  useReducedMotion,
  useScroll,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { ChannelCanvas, type ChannelVariant } from "./ChannelCanvas";

interface Panel {
  label: string;
  title: string;
  body: string;
  variant: ChannelVariant;
  canvasLabel: string;
}

const PANELS: readonly Panel[] = [
  {
    label: "input",
    title: "Drop the video",
    body: "Upload straight in, or point RippleUGC at a Drive folder. Every file lands in your library, ready.",
    variant: "stone",
    canvasLabel: "A stone dropping into water, sending out rings",
  },
  {
    label: "queue",
    title: "It schedules itself",
    body: "Posts space themselves across your calendar with auto-jittered times, so the cadence never looks robotic.",
    variant: "grid",
    canvasLabel: "A calendar grid of dots filling itself in",
  },
  {
    label: "broadcast",
    title: "It posts everywhere",
    body: "TikTok, Instagram, YouTube and Facebook, through official APIs, with automatic retries when a platform hiccups.",
    variant: "broadcast",
    canvasLabel: "Broadcast rings expanding from a source and lighting up four platform nodes",
  },
  {
    label: "ledger",
    title: "You watch the numbers",
    body: "Views, posts and earnings, per video, per UGC deal, per month, in one dashboard you check once.",
    variant: "chart",
    canvasLabel: "An area chart line rising from left to right",
  },
];

function PanelContent({ panel, index }: { panel: Panel; index: number }) {
  return (
    <div className="mx-auto grid w-full max-w-[1240px] grid-cols-12 items-center gap-8 px-5 md:gap-10 md:px-10">
      <div
        className={`col-span-12 md:col-span-6 ${index % 2 === 1 ? "md:translate-y-6" : ""}`}
      >
        <p className="fable-mono text-[13px] lowercase tracking-wide text-[#4AE8C8]/80">
          {panel.label}
        </p>
        <h3 className="fable-display mt-4 text-4xl font-bold tracking-tight text-[#EEF2F7] md:text-5xl">
          {panel.title}
        </h3>
        <p className="mt-5 max-w-[38ch] text-base leading-relaxed text-[#8A94A8] md:text-lg">
          {panel.body}
        </p>
      </div>
      <div className="col-span-12 md:col-span-5 md:col-start-7">
        <ChannelCanvas
          variant={panel.variant}
          label={panel.canvasLabel}
          className={`aspect-[4/3] w-full max-w-[480px] ${index % 2 === 1 ? "md:-translate-y-6" : ""}`}
        />
      </div>
    </div>
  );
}

/**
 * The current line's path, built per panel period (1000 viewBox units each):
 * it runs low beneath the text column, rises to pass straight THROUGH the
 * canvas band at its vertical center, then falls away to hand over to the
 * next panel. Rendered ABOVE the panels so the canvases cannot occlude it.
 */
const CURRENT_PATH =
  "M 0 730 " +
  [0, 1000, 2000, 3000]
    .map(
      (x) =>
        `C ${x + 180} 752, ${x + 360} 748, ${x + 500} 692 ` +
        `C ${x + 560} 668, ${x + 560} 502, ${x + 665} 502 ` +
        `C ${x + 790} 502, ${x + 830} 512, ${x + 880} 548 ` +
        `C ${x + 935} 588, ${x + 965} 716, ${x + 1000} 730 `,
    )
    .join("");

/** The thin current that carries all four panels as one stream. */
function CurrentLine({ pathLength }: { pathLength: MotionValue<number> }) {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox="0 0 4000 1000"
      preserveAspectRatio="none"
    >
      {/* Soft glow under the line so it reads as connective tissue mid-pan. */}
      <motion.path
        d={CURRENT_PATH}
        fill="none"
        stroke="#4AE8C8"
        strokeOpacity="0.12"
        strokeWidth="6"
        vectorEffect="non-scaling-stroke"
        style={{ pathLength }}
      />
      <motion.path
        d={CURRENT_PATH}
        fill="none"
        stroke="#4AE8C8"
        strokeOpacity="0.5"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
        style={{ pathLength }}
      />
    </svg>
  );
}

/**
 * Panels are 88vw (not 100vw) so a mid-pan frame always shows one composed
 * panel plus the edge of the next: no dead-ink frames. Track = 4 x 88vw,
 * final x = -(352 - 100)vw.
 */
function PinnedChannel() {
  const outerRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: outerRef,
    offset: ["start start", "end end"],
  });
  const x = useTransform(scrollYProgress, [0.04, 0.96], ["0vw", "-252vw"], {
    clamp: true,
  });
  // The current still draws on as you travel, but its front always leads the
  // right viewport edge, so the line never ends abruptly inside the frame.
  const pathLength = useTransform(scrollYProgress, [0.04, 0.85], [0.42, 1], {
    clamp: true,
  });

  return (
    <div ref={outerRef} className="relative h-[420vh]">
      <div className="sticky top-0 flex h-[100dvh] items-center overflow-hidden">
        <motion.div style={{ x }} className="relative flex h-full w-max items-center">
          {PANELS.map((panel, i) => (
            <div key={panel.label} className="flex h-full w-[88vw] shrink-0 items-center">
              <PanelContent panel={panel} index={i} />
            </div>
          ))}
          <CurrentLine pathLength={pathLength} />
        </motion.div>
      </div>
    </div>
  );
}

function StackedChannel() {
  return (
    <div className="mx-auto w-full max-w-[1240px] space-y-16 px-0 py-16 md:space-y-24 md:py-24">
      {PANELS.map((panel, i) => (
        <PanelContent key={panel.label} panel={panel} index={i} />
      ))}
    </div>
  );
}

export function ChannelSection() {
  const prefersReduced = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const still = mounted && prefersReduced;

  return (
    <section aria-label="How a week runs through RippleUGC">
      {/* Visually the panels speak for themselves; the sr-only h2 keeps the
          document outline sequential (h1 hero -> h2 here -> h3 panels). */}
      <h2 className="sr-only">Your week, rerouted</h2>
      {still ? (
        <StackedChannel />
      ) : (
        <>
          <div className="hidden md:block">
            <PinnedChannel />
          </div>
          <div className="md:hidden">
            <StackedChannel />
          </div>
        </>
      )}
    </section>
  );
}
