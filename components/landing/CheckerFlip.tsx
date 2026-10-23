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
 * moved; there are no per-frame allocations.
 *
 * ═══ A SETTLED CELL IS NOT A CELL ANY MORE ═════════════════════════════════
 * Owner: *"once everything flips over to the logo, it should look like waves
 * ... make it look like actual waves."* A wave does not stop at a tile edge, and
 * for three builds this one did: every settled cell drew its own white fill and
 * its own four band segments, clipped to its own rect, and however carefully the
 * rects were bled into one another (a half-pixel of overlap, square caps to
 * re-stroke what the neighbour's fill covered) the review still measured a light
 * 1px line down every seam at devicePixelRatio 1 and on the phone. Sub-pixel
 * cell edges cannot be made to vanish by overlapping paint; each seam is a
 * COMPOSITING boundary, and antialiasing writes a lighter pixel there whatever
 * is on both sides of it.
 *
 * So there are no settled cells. There is ONE FIELD:
 *
 *   1. the union of every settled cell's rect, each edge snapped to a whole
 *      DEVICE pixel by the identical expression on both sides, so the rects
 *      share exact edges and the union is a single region with no interior
 *      boundary at all;
 *   2. filled white ONCE, and clipped to;
 *   3. the wave pattern stroked ONCE across the whole canvas — each band is one
 *      continuous chain of cubics from x=0 to x=cols, phase-continuous across
 *      every column, so a band crosses a former seam as a single stroked path
 *      and there is nothing at the seam to antialias.
 *
 * There is no bleed constant left, and no butt-cap gap, because there is no
 * per-cell paint to join up. Once every cell has settled the union is the whole
 * frame and even the clip is skipped.
 *
 * Only a cell that is CURRENTLY TURNING is drawn on its own — it has to be, it
 * is a card at an angle. It samples the SAME global pattern (its bands' heights
 * come from the same `amplitudeAt(pointDelay(...))` at the same global cell
 * boundaries), so a cell arriving at its back face is the field it is about to
 * join.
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
import { useMotionValueEvent, useReducedMotion, useScroll } from "framer-motion";

import {
  MARK_BANDS,
  MARK_RISE,
  MARK_STROKE,
  PHASE_A_END,
  amplitudeAt,
  cellMirrorX,
  cellReveal,
  columnsForWidth,
  flipProgress,
  markBands,
  pointDelay,
  rowsForFrame,
  snapEdge,
  stillWater,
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

/* ⚠️ THE CHECKERBOARD OPENS IN DEEP WATER, NOT AT THE SURFACE. The ribbon's
   frame mixes from `--landing-blue` down to `--landing-deep` across its track
   (see `brand-ribbon-depth.ts`), and its LAST pinned frame is this section's
   FIRST, so this must be the ribbon's destination or the hand-off is a
   full-width step. Everything else on the page keeps `--landing-blue`. */
const BLUE = "var(--landing-deep, #00216F)";
const BLUE_FALLBACK = "#00216F";
const WHITE = "#FFFFFF";

/** Perspective distance for a turning card, in cell sides. Five is a card held at arm's length. */
const PERSPECTIVE = 5;

/** The band family, restated as numbers the paint loop can use without allocating. */
const PITCH = 1 / MARK_BANDS;
const RISE = MARK_RISE * PITCH;
const BAND_COUNT = markBands(1).length;
const BAND_FIRST = -(BAND_COUNT - MARK_BANDS) / 2;
/**
 * How many band centres lie outside the frame but still lean into it. The same
 * number the per-cell family spills by, so the global chain and a turning cell
 * draw the identical set of bands.
 */
const BAND_SPILL = -BAND_FIRST;

/** Scratch for one turning cell's endpoint amplitudes: `[x0, x1]` per band. Module-level so a frame allocates nothing. */
const CELL_AMP = new Float64Array(2 * BAND_COUNT);

/**
 * Scratch for ONE global band's height at every column boundary, `cols + 1`
 * entries. {@link columnsForWidth} returns at most 18, so 32 is a ceiling no
 * viewport can reach; the paint loop asserts nothing and simply reuses it.
 */
const EDGE_Y = new Float64Array(32);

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
    const token = getComputedStyle(canvas).getPropertyValue("--landing-deep").trim();
    if (token) blueRef.current = token;
    lastProgress.current = Number.NaN;
  }, [grid]);

  // ── Progress ─────────────────────────────────────────────────────────────
  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /*
   * No spring between the scroll and the paint. One used to sit here (Lenis
   * delivers scroll in uneven steps), but a spring is a timed animation layered
   * on the scroll: a frame in motion was not a pure map of scroll position and
   * took about a second to converge after the wheel stopped. Lenis already
   * lerps the scroll itself every frame, which is all the smoothing the front
   * needs, and every frame is now exactly the scroll's.
   */

  /** Draws the whole frame for one progress. No React involved. */
  const paint = useCallback(
    (trackProgress: number) => {
      const ctx = ctxRef.current;
      if (!ctx || !grid) return;
      const progress = flipProgress(trackProgress);
      // A still frame costs nothing: redraw only when progress has moved.
      if (Math.abs(progress - lastProgress.current) < 1e-4) return;
      lastProgress.current = progress;

      const { cols, rows, cell, width, height, dpr } = grid;
      const blue = blueRef.current;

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

      // The still water's thinning and fading are frame-wide (see
      // `stillWater`): once both are gone the frame is white and stays so.
      const still = stillWater(progress);
      if (still.alpha <= 0 || still.width <= 0) return;
      // ⚠️ `lineCap` IS "butt", NOT "square". A global band is ONE path from the
      // left edge of the frame to the right, so the only caps in the whole
      // frame are the two off-canvas ones; the square caps the per-cell build
      // needed (to re-paint the half-pixel a neighbour's fill had covered) no
      // longer have anything to repair, and inside a turning card they would
      // print a stub of stroke past the card's edge.
      ctx.lineCap = "butt";
      ctx.lineJoin = "round";
      ctx.strokeStyle = blue;
      ctx.lineWidth = MARK_STROKE * still.width;
      // Safe before the white fills below: `stillWater` holds alpha at 1 until
      // STILL_AT (0.9), long after the last cell settles, so no fill is ever
      // translucent over blue.
      ctx.globalAlpha = still.alpha;

      // ── THE SETTLED FIELD: ONE REGION, ONE PATTERN ─────────────────────────
      // Not one region per cell. See the header: a per-cell seam is a
      // compositing boundary and antialiasing writes a light pixel down it at
      // DPR 1 and on a phone's fractional cell, however the paint is bled.
      const everySettled = progress >= PHASE_A_END;
      ctx.save();
      let fieldExists = everySettled;
      if (!everySettled) {
        // The union of the settled cells' rects, in DEVICE pixels. Both sides
        // of a shared edge round the identical expression, so the edge is the
        // same whole pixel from both cells: the union has no interior boundary.
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        for (let row = 0; row < rows; row++) {
          for (let col = 0; col < cols; col++) {
            if (cellReveal(progress, row, col, rows, cols) < 1) continue;
            const x0 = snapEdge(col, cell, dpr);
            const x1 = snapEdge(col + 1, cell, dpr);
            const y0 = snapEdge(row, cell, dpr);
            const y1 = snapEdge(row + 1, cell, dpr);
            ctx.rect(x0, y0, x1 - x0, y1 - y0);
            fieldExists = true;
          }
        }
        if (fieldExists) {
          ctx.fillStyle = WHITE;
          ctx.fill();
          ctx.clip();
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      if (fieldExists) {
        // One cell = one unit, so the band family is the same numbers a cell
        // uses and the stroke width is in cell units, as it always was.
        ctx.scale(cell, cell);
        ctx.beginPath();
        const lastBand = rows * MARK_BANDS + BAND_SPILL - 1;
        for (let m = -BAND_SPILL; m <= lastBand; m++) {
          const centre = (m + 0.5) * PITCH;
          // The band's height at every column boundary. The sign alternates
          // because odd columns show the mark mirrored (`cellMirrorX`): a band
          // climbs across an even column and descends across an odd one, which
          // is what makes the family a sinusoid two cells long rather than a
          // row of icons. The amplitude is the CONTINUOUS field at that
          // boundary, so the calming never steps from one column to the next.
          for (let j = 0; j <= cols; j++) {
            const amp = amplitudeAt(progress, pointDelay(j, centre, rows, cols));
            EDGE_Y[j] = centre + (j % 2 === 0 ? amp : -amp) * RISE * 0.5;
          }
          ctx.moveTo(0, EDGE_Y[0]);
          for (let j = 0; j < cols; j++) {
            // Flat at both ends (both control points share their endpoint's
            // height), so consecutive segments meet with matching slope and
            // the chain is smooth through every former seam.
            ctx.bezierCurveTo(j + 0.5, EDGE_Y[j], j + 0.5, EDGE_Y[j + 1], j + 1, EDGE_Y[j + 1]);
          }
        }
        ctx.stroke();
      }
      ctx.restore();

      // ── THE CELLS STILL TURNING ────────────────────────────────────────────
      // Only these are drawn one at a time, because only these are at an angle.
      if (everySettled) return;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const reveal = cellReveal(progress, row, col, rows, cols);

          // Below 90°: ONLY the front face. A blue face narrowing over the
          // blue ground is indistinguishable from the ground, so the cell is
          // simply the ground until the back face shows. Drawing it would be
          // drawing nothing — and drawing a white ground here is the "white
          // square behind the icon" the owner rejected. At or past 1 the cell
          // is part of the field above and is not a cell any more.
          if (reveal < 0.5 || reveal >= 1) continue;

          // The amplitude of each band at ITS TWO ENDPOINTS, on the cell's own
          // global column boundaries — the SAME samples the global chain takes
          // there, so the card lands on the field it joins.
          const mirrored = cellMirrorX(row, col);
          for (let i = 0; i < BAND_COUNT; i++) {
            const py = row + (BAND_FIRST + i + 0.5) * PITCH;
            const left = amplitudeAt(progress, pointDelay(col, py, rows, cols));
            const right = amplitudeAt(progress, pointDelay(col + 1, py, rows, cols));
            // In unit coordinates x=0 is the screen-left edge — unless the
            // cell is mirrored, in which case it is the screen-right edge.
            CELL_AMP[2 * i] = mirrored ? right : left;
            CELL_AMP[2 * i + 1] = mirrored ? left : right;
          }

          ctx.save();
          ctx.translate(col * cell + cell / 2, row * cell + cell / 2);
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
          ctx.scale(xR - xL, cell);
          if (mirrored) ctx.scale(-1, 1);
          ctx.translate(-0.5, -0.5);
          ctx.beginPath();
          for (let i = 0; i < BAND_COUNT; i++) {
            const centre = (BAND_FIRST + i + 0.5) * PITCH;
            const y0 = centre + (CELL_AMP[2 * i] * RISE) / 2;
            const y1 = centre - (CELL_AMP[2 * i + 1] * RISE) / 2;
            ctx.moveTo(0, y0);
            ctx.bezierCurveTo(0.5, y0, 0.5, y1, 1, y1);
          }
          ctx.stroke();
          ctx.restore();
        }
      }
    },
    [grid],
  );

  // Repaint whenever the grid is rebuilt, and hold the harness at its value.
  useEffect(() => {
    paint(isHarness ? (progressOverride as number) : scrollYProgress.get());
  }, [isHarness, paint, progressOverride, scrollYProgress]);

  useMotionValueEvent(scrollYProgress, "change", (p) => {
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
      data-landing-vh-section=""
      data-static-frame={staticFrame ? "" : undefined}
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
            : "sticky top-[var(--nav-height)] h-[calc(100vh-var(--nav-height))] supports-[height:1svh]:h-[calc(100svh-var(--nav-height))] w-full overflow-hidden"
        }
        /* ⚠️ ONE BLUE, SHARED WITH THE RIBBON. The section above ends its
           descent on this exact colour, so the two read as one continuous
           ground. The value lives in `app/globals.css` as `--landing-deep`;
           the literal is the fallback.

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
