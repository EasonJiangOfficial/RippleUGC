"use client";

/**
 * CHECKER FLIP — the still frame between the brand ribbon and the typeform.
 *
 * Owner, 2026-09-03: *"after the 3rd section have a transition effect where the
 * frame is still and as you see squares flip around in a checkered pattern from
 * the bottom left corner of the screen to the top right until it's alternating
 * blue and white and then all the other blue squares flip at the end in a wave
 * like timing"*.
 *
 * ═══ THE FRAME IS STILL. NOTHING TRANSLATES ════════════════════════════════
 * That is the first clause of the brief and it is also the hard part. Section 3
 * ends on a full-bleed International Klein Blue and section 5 begins on white,
 * so this section's whole job is to get from one to the other WITHOUT the page
 * appearing to move: the viewport is pinned, and the only thing that changes is
 * which face of each square is pointing at you.
 *
 * ⚠️ SO THE PIN HANDOFF IS COPIED FROM `BrandRibbon.tsx`, DELIBERATELY, AND
 * MUST STAY IN STEP WITH IT. That file solved this exact problem for the 2→3
 * boundary and its docblock records why: between one sticky frame unpinning and
 * the next one pinning there is a whole viewport of UNPINNED page, and the eye
 * reads any full-bleed translation as "a new section arriving" even when both
 * sections are the same colour. The fix is two halves and neither works alone:
 *
 *   1. {@link SECTION_OVERLAP} pulls this section up by exactly one frame
 *      height, so it pins on the same pixel the ribbon's frame unpins. There is
 *      no unpinned stretch left to slide.
 *   2. The frame paints NOTHING until it is pinned. The overlap means this box
 *      now covers the tail of the ribbon and this element comes later in the
 *      DOM, so an opaque background here would slide up over the ribbon and
 *      wipe it out from the bottom — trading one visible translation for a
 *      worse one.
 *
 * Change the frame height in one file and it must change in both.
 *
 * ═══ THE GROUND UNDER THE CARDS IS ITSELF A CHECKERBOARD ═══════════════════
 * ⚠️ AND IT HAS TO BE. The first build put the cards on a flat Klein ground,
 * which is right for phase 1 and visibly wrong for phase 2: a card passing
 * through 90° has no width, so what you see through it is the ground — and in
 * phase 2 the ground was blue while every neighbour had already turned white.
 * Measured at 1440 and at 375, progress 0.75 and 0.9, the phase-2 wave front
 * read as a scatter of thin blue rectangles and part-drawn outlines lying on a
 * white field. Debris, not cards turning.
 *
 * The ground each cell needs is the colour that cell STARTED on for its
 * neighbours' purposes — blue under the cells that turn in phase 1, white under
 * the ones that turn in phase 2 — which is exactly a checkerboard offset from
 * the cards by nothing at all. So it is painted as ONE `conic-gradient` on the
 * grid container, tiled at twice the cell size: no extra element, no extra
 * work per frame, and an edge-on card now vanishes into its own ground in both
 * phases instead of punching a hole in the frame.
 *
 * ═══ NO REACT PER FRAME ════════════════════════════════════════════════════
 * One motion subscription writes every cell's transform straight onto the DOM
 * node through a ref, exactly as `BrandRibbon` does. React re-renders only when
 * the GRID changes — a resize, a breakpoint — which is a handful of times in a
 * session. `will-change` is raised only on the cells actually mid-flip: putting
 * it on all ~200 permanently promotes 200 layers and costs more GPU memory than
 * the animation saves.
 *
 * All timing lives in `checker-flip-grid.ts` as pure functions of progress, so
 * the section is exactly reversible and the choreography is testable without a
 * browser.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
} from "framer-motion";

import {
  cellAxis,
  cellFlip,
  columnsForWidth,
  flipProgress,
  rowsForFrame,
} from "./checker-flip-grid";

/**
 * How far this section is pulled up over the one above it.
 *
 * Identical to `BrandRibbon`'s constant and for the identical reason: the
 * sticky child is `100svh - nav-height` tall, so pulling the section up by that
 * much makes it pin on the pixel the frame above unpins.
 */
const SECTION_OVERLAP = "calc(var(--nav-height) - 100svh)";

/**
 * Scroll track length.
 *
 * Owner, 2026-09-03: *"the 3rd transition going onto the new section too
 * fast"*. At 220svh both phases fit in about 120svh of wheel travel, which is
 * one flick — the wave front was there and gone. 560svh gives the choreography
 * ~253svh, more than twice the travel, and still leaves the ~207svh frozen tail
 * `FLIP_SHARE` carves out of the end.
 */
const TRACK_HEIGHT = "560svh";

const BLUE = "var(--landing-blue, #002FA7)";
const WHITE = "#FFFFFF";

/**
 * Card faces bleed half a pixel past their cell on every side.
 *
 * A grid of fractional cells (1440/18 is clean, 375/8 is not) puts face edges
 * on sub-pixel boundaries, and a white face that rounds one way next to a
 * neighbour that rounds the other leaves a one-pixel blue hairline — a visible
 * grid drawn across the flat white frame the section is supposed to END on.
 * Overlapping the faces removes the seam in both axes; at half a pixel it is
 * invisible during the flip itself.
 */
const FACE_BLEED = "-0.5px";

type Grid = { cols: number; rows: number; cell: number };

export default function CheckerFlip({
  progressOverride,
}: {
  /**
   * Drives the section from a value instead of from scroll, for
   * `/review/harness/checker-flip`. Production never passes it; when it is set
   * the section drops its scroll track and its pin and renders one static
   * frame, because a harness that has to be scrolled cannot be screenshotted at
   * a named progress.
   */
  progressOverride?: number;
} = {}) {
  const isHarness = typeof progressOverride === "number";

  const prefersReduced = useReducedMotion() ?? false;
  /**
   * ⚠️ `useReducedMotion` DISAGREES WITH ITSELF ACROSS HYDRATION — it reads
   * `matchMedia` in a state initialiser, so on a machine asking for reduced
   * motion the first CLIENT render says true while the SERVER render said
   * false. The track's height depends on it, which makes that a hydration
   * error rather than a cosmetic one. Same guard as `BrandRibbon`.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const reduced = mounted && prefersReduced;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const fadeRef = useRef<HTMLDivElement | null>(null);
  const cellRefs = useRef<(HTMLDivElement | null)[]>([]);

  /** Last angle written per cell, and whether it was promoted. Change detection
   *  keeps a still frame free: at rest the loop writes nothing at all. */
  const lastAngle = useRef<Float32Array>(new Float32Array(0));
  const lastLive = useRef<Uint8Array>(new Uint8Array(0));

  // ── The grid, measured from the frame ────────────────────────────────────
  const [grid, setGrid] = useState<Grid | null>(null);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || reduced) return;

    const measure = () => {
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cols = columnsForWidth(rect.width);
      const cell = rect.width / cols;
      const rows = rowsForFrame(rect.height, cell);
      setGrid((prev) =>
        prev && prev.cols === cols && prev.rows === rows && prev.cell === cell
          ? prev
          : { cols, rows, cell },
      );
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(frame);
    return () => ro.disconnect();
  }, [reduced]);

  /** One entry per cell, in DOM order. Rebuilt only when the grid changes. */
  const cells = useMemo(() => {
    if (!grid) return [];
    const out: { row: number; col: number; axis: "X" | "Y" }[] = [];
    for (let row = 0; row < grid.rows; row++) {
      for (let col = 0; col < grid.cols; col++) {
        out.push({ row, col, axis: cellAxis(row) });
      }
    }
    return out;
  }, [grid]);

  useEffect(() => {
    cellRefs.current.length = cells.length;
    lastAngle.current = new Float32Array(cells.length).fill(Number.NaN);
    lastLive.current = new Uint8Array(cells.length);
  }, [cells.length]);

  // ── Progress ─────────────────────────────────────────────────────────────
  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /**
   * Spring-smoothed, because Lenis delivers scroll in variable-sized jumps and
   * a wave front that steps unevenly reads as dropped frames rather than as
   * motion. Critically damped-ish and stiff: this must FOLLOW the scroll, not
   * lag behind it, or scrubbing back and forth feels rubbery.
   */
  const smooth = useSpring(scrollYProgress, {
    stiffness: 160,
    damping: 34,
    restDelta: 0.0005,
  });

  /** Writes every transform for one progress. No React involved. */
  const paint = useCallback(
    (trackProgress: number) => {
      // Everything past `FLIP_SHARE` is the frozen white tail, and maps to 1.
      const progress = flipProgress(trackProgress);
      if (fadeRef.current) {
        // Reduced motion: one crossfade, no cards.
        fadeRef.current.style.opacity = String(progress);
        return;
      }
      if (!grid) return;

      const angles = lastAngle.current;
      const live = lastLive.current;
      for (let i = 0; i < cells.length; i++) {
        const node = cellRefs.current[i];
        if (!node) continue;
        const { row, col, axis } = cells[i];
        const flip = cellFlip(progress, row, col, grid.rows, grid.cols);
        const angle = 180 * flip;
        // Sub-tenth-of-a-degree changes are below a pixel on an 80px card.
        if (Math.abs(angle - angles[i]) < 0.05) continue;
        angles[i] = angle;
        node.style.transform = `perspective(760px) rotate${axis}(${angle.toFixed(2)}deg)`;

        const isLive = flip > 0 && flip < 1 ? 1 : 0;
        if (isLive !== live[i]) {
          live[i] = isLive;
          node.style.willChange = isLive ? "transform" : "";
        }
      }
    },
    [cells, grid],
  );

  // Repaint whenever the grid is rebuilt, and hold the harness at its value.
  useEffect(() => {
    paint(isHarness ? (progressOverride as number) : reduced ? 0 : smooth.get());
  }, [isHarness, paint, progressOverride, reduced, smooth]);

  useMotionValueEvent(smooth, "change", (p) => {
    if (isHarness) return;
    paint(p);
  });

  /**
   * ═══ THE PIN WATCHER ══════════════════════════════════════════════════════
   * Copied from `BrandRibbon`, including both of its measured lessons: the nav
   * token is read ONCE (a `getComputedStyle` inside a scroll handler is a
   * forced style recalculation on the busiest event the page has) and the write
   * is CONDITIONAL (assigning `opacity` every frame costs the same again).
   *
   * ⚠️ THE TEST IS THE ELEMENT'S OWN RECT, NOT `scrollYProgress`. Progress is
   * clamped to 0 until the section's top meets the VIEWPORT top, which is
   * `nav-height` px after the frame has already pinned — driving this from
   * progress leaves a 56px window with the frame still invisible and the page
   * already sliding.
   */
  useEffect(() => {
    if (isHarness || reduced) return;
    const frame = frameRef.current;
    if (!frame) return;

    let nav = 56;
    let pinned: boolean | null = null;

    const readNav = () => {
      const v = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
      );
      if (Number.isFinite(v)) nav = v;
    };

    const sync = () => {
      const next = frame.getBoundingClientRect().top <= nav + 1;
      if (next === pinned) return;
      pinned = next;
      frame.style.opacity = next ? "1" : "0";
    };

    const onResize = () => {
      readNav();
      sync();
    };

    readNav();
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", sync);
      window.removeEventListener("resize", onResize);
    };
  }, [isHarness, reduced]);

  const staticFrame = isHarness || reduced;

  return (
    <section
      ref={trackRef}
      aria-hidden="true"
      className="relative w-full"
      /* ⚠️ THE SECTION IS TRANSPARENT AND THE BLUE IS ON THE FRAME. The negative
         margin makes this box overlap the tail of the ribbon, and this element
         paints later, so a background here would cover the ribbon as it scrolls
         past. See the pin watcher above. */
      style={{
        height: staticFrame
          ? "calc(100svh - var(--nav-height))"
          : TRACK_HEIGHT,
        marginTop: staticFrame ? undefined : SECTION_OVERLAP,
      }}
    >
      <div
        ref={frameRef}
        className={
          staticFrame
            ? "relative h-full w-full overflow-hidden"
            : "sticky top-[var(--nav-height)] h-[calc(100svh-var(--nav-height))] w-full overflow-hidden"
        }
        /* ⚠️ ONE BLUE, SHARED WITH THE RIBBON. The section above ends by
           flooding the viewport with the same International Klein Blue, so the
           two read as one continuous ground and any drift between them is a
           seam across the full width. The value lives in `app/globals.css` as
           `--landing-blue`; the literal is the fallback, not a second source of
           truth. It is a style rather than a Tailwind arbitrary class so the
           `var()` cannot be lost to a JIT scan of a class string.

           `opacity` starts at 0 and the pin watcher raises it; the harness and
           reduced motion have no approach to hide, so they start visible. */
        style={{
          backgroundColor: BLUE,
          opacity: staticFrame ? 1 : 0,
        }}
      >
        {reduced ? (
          /* Reduced motion gets the destination, not the journey: one plain
             crossfade from the ribbon's blue to the typeform's white. No cards,
             no perspective, no per-frame writes. */
          <div
            ref={fadeRef}
            className="absolute inset-0"
            style={{ backgroundColor: WHITE, opacity: 0 }}
          />
        ) : (
          grid && (
            <div
              className="absolute inset-0"
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${grid.cols}, 1fr)`,
                gridAutoRows: `${grid.cell}px`,
                /* The rows over-fill the frame (the last one is clipped), and a
                   background only paints inside its own box — so the box is the
                   GRID's height, not the frame's, or the clipped strip would
                   have no ground of its own. */
                height: `${grid.rows * grid.cell}px`,
                /* The checkerboard ground. Quadrants run clockwise from 12
                   o'clock, so this is top-right white, bottom-right blue,
                   bottom-left white, top-left blue — i.e. blue wherever
                   `(row + col)` is even, which is `cellPhase`'s first set. */
                backgroundImage: `conic-gradient(${WHITE} 0 25%, ${BLUE} 0 50%, ${WHITE} 0 75%, ${BLUE} 0)`,
                backgroundSize: `${grid.cell * 2}px ${grid.cell * 2}px`,
              }}
            >
              {cells.map((c, i) => (
                <div
                  key={`${c.row}-${c.col}`}
                  ref={(el) => {
                    cellRefs.current[i] = el;
                  }}
                  style={{
                    position: "relative",
                    transformStyle: "preserve-3d",
                    transform: `perspective(760px) rotate${c.axis}(0deg)`,
                  }}
                >
                  <span
                    className="absolute"
                    style={{
                      inset: FACE_BLEED,
                      backfaceVisibility: "hidden",
                      backgroundColor: BLUE,
                    }}
                  />
                  <span
                    className="absolute"
                    style={{
                      inset: FACE_BLEED,
                      backfaceVisibility: "hidden",
                      backgroundColor: WHITE,
                      transform: `rotate${c.axis}(180deg)`,
                    }}
                  />
                </div>
              ))}
            </div>
          )
        )}
      </div>
    </section>
  );
}

/** Re-exported so a consumer can assert the pin math without a second literal. */
export { SECTION_OVERLAP, TRACK_HEIGHT };
