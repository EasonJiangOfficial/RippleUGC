"use client";

/**
 * THE INTERLUDES: dark water fills the frame between the steps, and a
 * paragraph in the owner's voice sits on it.
 *
 * Owner, 2026-09-04: *"For the paragraph text maybe in between each of the
 * steps in the footage, have a dark overlay appear going from the bottom up
 * until it covers the entire screen. It's like a wave, like water filling the
 * phone. It's a dark overlay that starts from the bottom going up till the
 * entire screen is kind of dark, with the paragraph in white text over it. As
 * you scroll more this animation happens while you scroll and just extends
 * the scroll length to fit this in. Do this in between each step. For exiting
 * the animation you just keep on scrolling and the text disappears. The
 * overlay goes down like the wave, like water draining, and you keep
 * scrolling and it moves on to the footage starting to play again. And
 * obviously the footage pauses when this overlay thing starts."*
 *
 * ═══ WHERE IT IS IN THE WATER ═════════════════════════════════════════════
 * The word stack is the plunge (DESIGN.md, "The water story"). These are the
 * three moments the visitor is held under: the frame goes dark navy — the
 * seabed's colour, `--loud`, the one ground the page allows besides white and
 * Klein blue — and the words on the blue panel are what the water covers.
 *
 * ═══ A FIXED LAYER ON <body>, ABOVE THE PHONE ═════════════════════════════
 * The 3D phone is a fixed canvas at `z-40` in the ROOT stacking context, and
 * the word-stack section isolates itself at `z-0` — so nothing rendered
 * inside the section can ever paint over the phone. This overlay is therefore
 * portalled to <body> (the same move the ribbon's near-half canvas makes) at
 * `z-[45]`: over the phone (40) and the ribbon's band (41), under the nav
 * (50). It is keyed from the SAME `scrollYProgress` the stack runs on, so it
 * cannot drift from the words or the footage.
 *
 * ═══ THE WAVE IS THE FLOOD'S OWN CREST, TURNED ════════════════════════════
 * `floodEdgePath` / `floodEdgeLine` are imported, not copied, and drawn
 * through the same `matrix(0 1 1 0 0 0)` transpose the mobile flood uses, so
 * the crest that rises here is the crest that sweeps the exit. One geometry.
 *
 * ⛔ TRANSFORM AND OPACITY ONLY, AND A PURE MAP OF SCROLL. The wrapper
 * translates; the text fades and rises; nothing latches. Scroll up and the
 * water drains back into the floor. Spring-smoothed ONCE, at the source, with
 * the flood's own constants. The crest's `d` is rebuilt per frame like the
 * flood's, for the same reason and at the same bounded cost.
 *
 * ⚠️ 0.92 ALPHA AS GROUP OPACITY, NOT PER FILL. The crest SVG and the body
 * block meet along an edge; two 0.92 fills overlapping there would show a
 * darker hairline, and a gap would show a light one. Opaque fills under one
 * group opacity composite once, so the seam cannot exist.
 *
 * Reduced motion never reaches this file: `WordStack` renders its still
 * branch, which carries the three paragraphs as static navy panels.
 */

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  motion,
  useSpring,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  WORD_STACK_INTERLUDES,
  activeInterlude,
  floodEdgeLine,
  floodEdgePath,
  floodEdgePhase,
  interludeCover,
  interludeProgress,
  interludeTextOpacity,
  interludeTextRise,
} from "./word-stack-motion";

/** The crest band's height as a fraction of the viewport — the mobile flood's. */
const CREST_PCT = 15;
/** The seabed. Opaque here; the group opacity below is the 0.92. */
const WATER = "var(--loud)";
const WATER_ALPHA = 0.92;
const INK = "var(--loud-text)";

/** The spring the flood uses — the same water, the same mass. */
const SPRING = { stiffness: 90, damping: 26, mass: 0.55, restDelta: 0.0005 };

export function WordStackInterlude({
  progress,
}: {
  /** The word stack's RAW track progress, 0..1. */
  progress: MotionValue<number>;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const smooth = useSpring(progress, SPRING);
  const cover = useTransform(smooth, interludeCover);
  // 0 → parked one crest below the bottom edge; 1 → the crest is off the top.
  const y = useTransform(cover, (c) => `${(1 - c) * (100 + CREST_PCT)}%`);
  const phase = useTransform(cover, floodEdgePhase);
  const edgeBody = useTransform(phase, (v) => floodEdgePath(v));
  const edgeLine = useTransform(phase, (v) => floodEdgeLine(v));
  // Off the compositor entirely while no water is up.
  const visibility = useTransform(cover, (c) => (c > 0.0005 ? "visible" : "hidden"));

  if (!mounted) return null;
  return createPortal(
    <motion.div
      data-word-stack-interlude=""
      className="pointer-events-none fixed inset-0 z-[45] overflow-hidden"
      style={{ visibility }}
    >
      {/* The water: crest above, body below, one group opacity. */}
      <motion.div
        aria-hidden="true"
        className="absolute inset-0"
        style={{ y, opacity: WATER_ALPHA, willChange: "transform" }}
      >
        <motion.svg
          className="absolute inset-x-0 bottom-full w-full"
          style={{ height: `${CREST_PCT}%` }}
          viewBox="0 0 1000 120"
          preserveAspectRatio="none"
        >
          {/* The flood's crest, transposed to run horizontally — see the
              note on the mobile flood in WordStack.tsx. */}
          <g transform="matrix(0 1 1 0 0 0)">
            <motion.path d={edgeBody} fill={WATER} />
            <motion.path
              d={edgeLine}
              fill="none"
              stroke="rgba(255,255,255,0.22)"
              strokeWidth={1.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        </motion.svg>
        {/* ⚠️ THE BODY STARTS 2px INSIDE THE CREST SVG, NOT AT ITS EDGE. Butted
            exactly, the sub-pixel join between the SVG's bottom and this block
            read as a light hairline across the whole width (seen at 1440 and
            375 mid-rise). Under one group opacity the overlap is invisible, so
            the block reaches up into the water the crest has already filled. */}
        <div
          className="absolute inset-x-0 h-[200%]"
          style={{ background: WATER, top: "-2px" }}
        />
      </motion.div>

      {/* The paragraphs: one block per interlude, only the active one has
          any opacity. Under the nav, centred in the frame, on the page's
          content axis. */}
      <div
        className="absolute inset-0 flex items-center"
        style={{ paddingTop: "var(--nav-height)" }}
      >
        <div className="landing-container">
          {/* One grid cell, three occupants: the slot is as tall as the
              longest paragraph, so the centring never shifts between
              interludes and nothing is ever positioned off the container's
              own inset. */}
          <div className="grid">
            {WORD_STACK_INTERLUDES.map((interlude, k) => (
              <InterludeText key={interlude.key} index={k} progress={smooth} />
            ))}
          </div>
        </div>
      </div>
    </motion.div>,
    document.body,
  );
}

/**
 * Split out because it owns two `useTransform` calls, and a hook inside a
 * `.map()` callback breaks the Rules of Hooks — an error, not a warning, in
 * this repo's `next build`.
 */
function InterludeText({
  index,
  progress,
}: {
  index: number;
  progress: MotionValue<number>;
}) {
  const t = useEditorT("landing");
  const { key } = WORD_STACK_INTERLUDES[index];
  const opacity = useTransform(progress, (p) =>
    activeInterlude(p) === index ? interludeTextOpacity(interludeProgress(p, index)) : 0,
  );
  const y = useTransform(progress, (p) =>
    activeInterlude(p) === index ? interludeTextRise(interludeProgress(p, index)) : 12,
  );
  return (
    <motion.div
      // All three share the one cell, so the frame never reflows between
      // interludes; only the active one carries any ink.
      className="[grid-area:1/1]"
      style={{ opacity, y, color: INK, willChange: "transform, opacity" }}
    >
      {/* Inter 800 for the heading, Inter 400 for the body — the one sans,
          two weights (DESIGN.md, "Type"). `max-w-[46ch]` is the measure. */}
      <h3
        className="font-extrabold tracking-tight text-[clamp(2rem,3.4vw,3.2rem)] leading-[1.05]"
      >
        {t(`wordStack.interlude.${key}.heading`)}
      </h3>
      <p className="mt-5 max-w-[46ch] text-[clamp(1.05rem,1.35vw,1.3rem)] leading-relaxed">
        {t(`wordStack.interlude.${key}.body`)}
      </p>
    </motion.div>
  );
}
