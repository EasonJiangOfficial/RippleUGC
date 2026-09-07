/**
 * THE SEAM BETWEEN THE WORD-STACK SECTION AND WHATEVER RENDERS ITS FLOOD.
 *
 * Owner, 2026-09-03, on the third attempt at the transition: *"it still doesnt
 * look good you did a lazy job and didnt make the block actually look like it
 * suddenly turned into water, if you looked at this you would think this
 * effect was cheap"*.
 *
 * He is right, and the reason is structural rather than a matter of tuning:
 * every version so far has been an ANALYTIC CURVE — a sum of sines, a tilt, a
 * level — and a closed-form surface cannot do the thing that makes a block
 * read as suddenly becoming liquid. There is no equation for a mass losing its
 * corners. That needs a real 2D fluid, and a real 2D fluid is its own
 * component with its own solver.
 *
 * ⛔ SO THIS FILE IS THE CONTRACT, AND IT IS THE ONLY THING THE TWO SIDES
 * SHARE. `WordStack` owns the scroll, the panels and the stacking order and
 * knows nothing about how the water is drawn; the flood component owns the
 * water and knows nothing about scroll tracks, word timings or the hand-off.
 * Neither imports the other's internals.
 *
 * ⚠️ `progress` IS ALREADY SPRING-SMOOTHED AND ALREADY EASED. Do not put a
 * second spring on it: Lenis jitter and the ease-in-out are handled on the
 * `WordStack` side, and a second filter on top adds lag the visitor reads as
 * the page being slow to respond. It is also REVERSIBLE — a pure function of
 * scroll position — so a renderer that latches state on the way down will
 * strand itself when the visitor scrolls back up. A fluid sim is allowed to
 * integrate over time, but it must be able to be driven backwards to a
 * plausible state, or it must re-seed when `progress` decreases.
 */

/** The pinned stage's geometry, in CSS pixels, remeasured on resize. */
export interface FloodGeometry {
  /** The stage's own box. The origin for every other number here. */
  readonly width: number;
  readonly height: number;
  /**
   * Where the white panel ends and the blue one begins, in px from the stage's
   * left edge. On a stacked (narrow) layout this is the full width and
   * `seamY` is the one that matters.
   */
  readonly seamX: number;
  /**
   * Where the white panel ends and the blue one begins vertically. Equals
   * `height` on the side-by-side layout.
   */
  readonly seamY: number;
  /**
   * ⚠️ TRUE BELOW `md`, WHERE THE PANELS ARE STACKED AND THE BLUE IS
   * UNDERNEATH — so the water starts at the BOTTOM rather than at the right.
   * A renderer that assumes the side-by-side arrangement will pour off the
   * wrong edge on every phone.
   */
  readonly stacked: boolean;
  /** Device pixel ratio at measure time, for a canvas that wants to match it. */
  readonly dpr: number;
}

/**
 * What `WordStack` hands whatever draws the water.
 *
 * ⛔ THE RENDERER MUST BE PIXEL-IDENTICAL TO THE PLAIN 50/50 SPLIT AT
 * `progress === 0`, AND THAT IS NOT A NICETY. Owner, on the frame before the
 * flood begins: *"also why is there already a corner poking out"* — the
 * placeholder's surface sat a few percent above the bottom at the seam, which
 * put a blue wedge into the white panel for the whole section above the
 * transition. Render nothing at 0, or render exactly the blue panel's own
 * rectangle clipped to it. Anything else is visible for four viewports of
 * scrolling before the effect it belongs to starts.
 */
export interface FloodRendererProps {
  /**
   * 0 when the left scene has finished fading and the water has not moved;
   * 1 when the viewport is flat, full-bleed `--landing-blue` with nothing
   * drawn on it. Already smoothed, already eased, reversible.
   */
  readonly progress: import("framer-motion").MotionValue<number>;
  /** `null` until the stage has been measured — render nothing until then. */
  readonly geometry: FloodGeometry | null;
}
