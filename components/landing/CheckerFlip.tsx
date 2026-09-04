"use client";

/**
 * CHECKER FLIP — the still frame between the brand ribbon and the feature cards.
 *
 * Owner, 2026-09-04: *"On the square section are you able to use my logo icon
 * instead of these squares? And then once everything flips over to the logo, it
 * should look like waves. ... I want it to look like a water effect throughout
 * this page. ... Ripple itself is named after water so this effect should
 * trigger a staggered effect to make it look like waves."*
 *
 * ═══ THE FRAME IS STILL. NOTHING TRANSLATES ════════════════════════════════
 * Section 3 ends on a full-bleed International Klein Blue and the cards begin
 * on white, so this section's whole job is to get from one to the other WITHOUT
 * the page appearing to move: the viewport is pinned, and the only thing that
 * changes is which face of each tile is pointing at you, and how much its water
 * is moving.
 *
 * ⚠️ THE PIN HANDOFF IS COPIED FROM `BrandRibbon.tsx`, DELIBERATELY, AND MUST
 * STAY IN STEP WITH IT. Between one sticky frame unpinning and the next one
 * pinning there is a whole viewport of UNPINNED page, and the eye reads any
 * full-bleed translation as "a new section arriving". Two halves, neither
 * works alone:
 *
 *   1. {@link SECTION_OVERLAP} pulls this section up by exactly one frame
 *      height, so it pins on the pixel the ribbon's frame unpins.
 *   2. The frame paints NOTHING until it is pinned — the overlap means this box
 *      covers the tail of the ribbon and comes later in the DOM, so an opaque
 *      background here would slide up over the ribbon and wipe it out.
 *
 * ═══ ONE CANVAS, NOT TWO HUNDRED NODES ═════════════════════════════════════
 * The first build was a DOM grid with two faces per cell. A face that carries
 * the MARK — four stroked wave bands whose amplitude and width animate — is not
 * a background colour, so the grid is now one `<canvas>` at device pixel ratio
 * and every frame is drawn from `checker-flip-grid.ts`'s pure functions. The
 * whole grid is redrawn on each progress change (≤ 200 cells, a few hundred
 * curves — well under a millisecond) and NOT redrawn when progress has not
 * moved; there are no per-frame allocations: the one Path2D of the settled mark
 * is built once, and cells mid-calm trace their bands straight onto the
 * context.
 *
 * ═══ HOW A TILE TURNS: A TWO-FACED CARD ════════════════════════════════════
 * Owner, from a capture of a live state: *"when the square turns it looks like
 * the logo/icon is turning but it's just a white square behind the icon that
 * shouldn't be happening"*. So a turning cell is a CARD with two faces and
 * nothing else: below 90° only the FRONT face is visible — a blue face
 * narrowing over the blue field it is still part of, which is simply blue; past
 * 90° only the BACK face — white with the mark, both scaled by the same |cos θ|
 * in a perspective trapezoid (the edge swinging toward the viewer taller and
 * further out) and CLIPPED to that trapezoid — over the blue slot it is turning
 * in. The white ground under a still-turning cell is never drawn: the first
 * canvas build drew the blue face narrowing over a WHITE ground and it read as a
 * picket fence of white bars, not as cards.
 *
 * ⚠️ NO OVERSHOOT ON THE ANGLE. A face that swings past flat and back opens a
 * hairline slit of ground at both its edges on every cell, and on a seamless
 * tiling those slits were visible across the finished field. The liquid
 * settle is in the water instead — each tile's waves heave once as it lands.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
} from "framer-motion";

import {
  MARK_STROKE,
  PHASE_A_END,
  RIPPLE_MARK_D,
  calmState,
  cellCalm,
  cellMirrorX,
  cellReveal,
  cellSwell,
  columnsForWidth,
  flipProgress,
  markBands,
  rowsForFrame,
} from "./checker-flip-grid";

/**
 * How far this section is pulled up over the one above it. Identical to
 * `BrandRibbon`'s constant and for the identical reason: the sticky child is
 * `100svh - nav-height` tall, so pulling the section up by that much makes it
 * pin on the pixel the frame above unpins.
 */
const SECTION_OVERLAP = "calc(var(--nav-height) - 100svh)";

/**
 * Scroll track length.
 *
 * Owner, 2026-09-03: *"the 3rd transition going onto the new section too
 * fast"*. The choreography has three beats — ONE ripple that turns every tile
 * to the mark (*"Like the diagonal staggering stuff"*), a hold so the wave field
 * reads, and the calming to white — so it gets 720svh: `FLIP_SHARE` gives the
 * beats 412svh of wheel (about 185svh for the front, 54svh of hold, 173svh of
 * calming) and leaves a 208svh frozen white tail, which is what `FeatureCards`
 * measures its 190svh overlap against — the same tail as before, so the cards'
 * hand-off is untouched. It was 760svh when the choreography had a fourth beat
 * (the checkerboard pass the owner then took back).
 */
const TRACK_HEIGHT = "720svh";

const BLUE = "var(--landing-blue, #002FA7)";
const BLUE_FALLBACK = "#002FA7";
const WHITE = "#FFFFFF";

/**
 * Settled faces bleed half a pixel past their cell on every side. Fractional
 * cells (375/8 is not clean) put edges on sub-pixel boundaries, and a stroke
 * clipped at one and continued in the neighbour leaves a lighter pixel column
 * at the seam. Overlapping the clips by 0.5px removes it; a turning face is
 * narrower than its cell anyway and needs none.
 */
const FACE_BLEED = 0.5;

/** Perspective distance for a turning card, in cell sides. Five is a card held at arm's length. */
const PERSPECTIVE = 5;

type Grid = {
  cols: number;
  rows: number;
  cell: number;
  width: number;
  height: number;
  dpr: number;
};

export default function CheckerFlip({
  progressOverride,
}: {
  /**
   * Drives the section from a value instead of from scroll, for
   * `/review/harness/checker-flip`. Production never passes it; when it is set
   * the section drops its scroll track and its pin and renders one static frame.
   */
  progressOverride?: number;
} = {}) {
  const isHarness = typeof progressOverride === "number";

  const prefersReduced = useReducedMotion() ?? false;
  /**
   * ⚠️ `useReducedMotion` DISAGREES WITH ITSELF ACROSS HYDRATION — it reads
   * `matchMedia` in a state initialiser, so the first CLIENT render says true
   * while the SERVER render said false. The track's height depends on it, which
   * makes that a hydration error. Same guard as `BrandRibbon`.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const reduced = mounted && prefersReduced;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const markRef = useRef<Path2D | null>(null);
  const blueRef = useRef(BLUE_FALLBACK);
  const lastProgress = useRef(Number.NaN);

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
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      setGrid((prev) =>
        prev &&
        prev.cols === cols &&
        prev.rows === rows &&
        prev.width === rect.width &&
        prev.height === rect.height &&
        prev.dpr === dpr
          ? prev
          : { cols, rows, cell, width: rect.width, height: rect.height, dpr },
      );
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(frame);
    return () => ro.disconnect();
  }, [reduced]);

  // Size the bitmap to the grid, at device pixels, and resolve the blue once.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !grid) return;
    canvas.width = Math.round(grid.width * grid.dpr);
    canvas.height = Math.round(grid.height * grid.dpr);
    canvas.style.width = `${grid.width}px`;
    canvas.style.height = `${grid.height}px`;
    const ctx = canvas.getContext("2d");
    ctxRef.current = ctx;
    if (!ctx) return;
    ctx.setTransform(grid.dpr, 0, 0, grid.dpr, 0, 0);
    if (typeof Path2D !== "undefined" && !markRef.current) {
      markRef.current = new Path2D(RIPPLE_MARK_D);
    }
    const token = getComputedStyle(canvas).getPropertyValue("--landing-blue").trim();
    if (token) blueRef.current = token;
    lastProgress.current = Number.NaN;
  }, [grid]);

  // ── Progress ─────────────────────────────────────────────────────────────
  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /**
   * Spring-smoothed, because Lenis delivers scroll in variable-sized jumps and
   * a wave front that steps unevenly reads as dropped frames. Stiff: this must
   * FOLLOW the scroll, not lag behind it.
   */
  const smooth = useSpring(scrollYProgress, {
    stiffness: 160,
    damping: 34,
    restDelta: 0.0005,
  });

  /** Draws the whole frame for one progress. No React involved. */
  const paint = useCallback(
    (trackProgress: number) => {
      const ctx = ctxRef.current;
      if (!ctx || !grid) return;
      const progress = flipProgress(trackProgress);
      // A still frame costs nothing: redraw only when progress has moved.
      if (Math.abs(progress - lastProgress.current) < 1e-4) return;
      lastProgress.current = progress;

      const { cols, rows, cell, width, height } = grid;
      const blue = blueRef.current;
      const mark = markRef.current;

      // ⚠️ THE GROUND IS THE FIELD'S COLOUR, NOT ALWAYS WHITE. While any cell is
      // still turning the ground is blue: a turning card draws only its faces,
      // and the slot around a narrowed face is the field it belongs to. The
      // first canvas build gave each turning cell its own blue ground fill
      // with the half-pixel bleed, and that bleed painted a blue hairline
      // across the white face of every settled neighbour — the thin dark
      // vertical lines on the 1440 capture of the crest. Once every cell has
      // settled (progress ≥ PHASE_A_END) the ground is white; the switch
      // happens under faces that cover every pixel, so it is invisible.
      ctx.fillStyle = progress < PHASE_A_END ? blue : WHITE;
      ctx.fillRect(0, 0, width, height);
      ctx.lineCap = "butt";
      ctx.strokeStyle = blue;

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const x = col * cell;
          const y = row * cell;
          const reveal = cellReveal(progress, row, col, rows, cols);

          // Below 90°: ONLY the front face. A blue face narrowing over the
          // blue ground is indistinguishable from the ground, so the cell is
          // simply the ground until the back face shows. Drawing it would be
          // drawing nothing — and drawing a white ground here is the "white
          // square behind the icon" the owner rejected.
          if (reveal < 0.5) continue;

          // The mark face, unfolding out of the centre line, then calming.
          const calm = calmState(cellCalm(progress, row, col, rows, cols));
          if (calm.alpha <= 0 || calm.width <= 0) continue;
          const amp = calm.amp * cellSwell(progress, row, col, rows, cols);
          const settled = reveal >= 1;

          ctx.save();
          ctx.translate(x + cell / 2, y + cell / 2);
          let faceScale = 1;
          if (settled) {
            // The settled back face: white, bled half a pixel over the seams,
            // and the mark clipped to it. The fill is not optional — during
            // phase A the ground under it is blue.
            ctx.beginPath();
            ctx.rect(-cell / 2 - FACE_BLEED, -cell / 2 - FACE_BLEED, cell + 2 * FACE_BLEED, cell + 2 * FACE_BLEED);
            ctx.fillStyle = WHITE;
            ctx.fill();
            ctx.clip();
          } else {
            // Past 90°: ONLY the back face, scaled by |cos θ| and clipped.
            // A card turning about its vertical axis, seen in perspective:
            // the edge swinging toward the viewer is taller and further out,
            // the edge swinging away shorter and nearer the centre. Without
            // this the turn reads as a bar chart, not a card.
            const theta = Math.PI * reveal;
            const hw = cell / 2;
            const z = hw * Math.sin(theta);
            const sL = PERSPECTIVE / (PERSPECTIVE + z / cell);
            const sR = PERSPECTIVE / (PERSPECTIVE - z / cell);
            const c = Math.abs(Math.cos(theta));
            const xL = -hw * c * sL;
            const xR = hw * c * sR;
            // The part of the cell the card does not yet cover is the blue
            // ground — the slot it is turning in. Nothing is drawn there.
            ctx.beginPath();
            ctx.moveTo(xL, -hw * sL);
            ctx.lineTo(xR, -hw * sR);
            ctx.lineTo(xR, hw * sR);
            ctx.lineTo(xL, hw * sL);
            ctx.closePath();
            ctx.fillStyle = WHITE;
            ctx.fill();
            ctx.clip();
            ctx.translate((xL + xR) / 2, 0);
            faceScale = (xR - xL) / cell;
          }
          ctx.scale(faceScale * cell, cell);
          if (cellMirrorX(row, col)) ctx.scale(-1, 1);
          ctx.translate(-0.5, -0.5);
          ctx.lineWidth = MARK_STROKE * calm.width;
          ctx.globalAlpha = calm.alpha;
          if (amp === 1 && mark) {
            ctx.stroke(mark);
          } else {
            ctx.beginPath();
            for (const { y0, y1 } of markBands(amp)) {
              ctx.moveTo(0, y0);
              ctx.bezierCurveTo(0.5, y0, 0.5, y1, 1, y1);
            }
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    },
    [grid],
  );

  // Repaint whenever the grid is rebuilt, and hold the harness at its value.
  useEffect(() => {
    paint(isHarness ? (progressOverride as number) : smooth.get());
  }, [isHarness, paint, progressOverride, smooth]);

  useMotionValueEvent(smooth, "change", (p) => {
    if (isHarness) return;
    paint(p);
  });

  /**
   * ═══ THE PIN WATCHER ══════════════════════════════════════════════════════
   * Copied from `BrandRibbon`, including both of its measured lessons: the nav
   * token is read ONCE (a `getComputedStyle` inside a scroll handler is a
   * forced style recalculation on the busiest event the page has) and the write
   * is CONDITIONAL.
   *
   * ⚠️ THE TEST IS THE ELEMENT'S OWN RECT, NOT `scrollYProgress`. Progress is
   * clamped to 0 until the section's top meets the VIEWPORT top, which is
   * `nav-height` px after the frame has already pinned.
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
        height: staticFrame ? "calc(100svh - var(--nav-height))" : TRACK_HEIGHT,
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
           two read as one continuous ground. The value lives in
           `app/globals.css` as `--landing-blue`; the literal is the fallback.

           Reduced motion gets the destination, not the journey: the static
           end frame, white. `opacity` starts at 0 and the pin watcher raises
           it; the harness and reduced motion have no approach to hide. */
        style={{
          backgroundColor: reduced ? WHITE : BLUE,
          opacity: staticFrame ? 1 : 0,
        }}
      >
        {!reduced && (
          <canvas ref={canvasRef} className="absolute inset-0 block" />
        )}
      </div>
    </section>
  );
}

/** Re-exported so a consumer can assert the pin math without a second literal. */
export { SECTION_OVERLAP, TRACK_HEIGHT };
