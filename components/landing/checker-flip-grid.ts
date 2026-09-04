/**
 * CHECKER FLIP — the pure geometry and timing behind the 3→4 transition.
 *
 * Owner, 2026-09-03: *"after the 3rd section have a transition effect where the
 * frame is still and as you see squares flip around in a checkered pattern from
 * the bottom left corner of the screen to the top right until it's alternating
 * blue and white and then all the other blue squares flip at the end in a wave
 * like timing"*.
 *
 * Everything in this file is a PURE function of scroll progress. That is the
 * whole design: the section is scroll-driven and therefore has to be exactly
 * reversible, and the only way to be reversible for free is to never hold
 * animation state at all. `CheckerFlip.tsx` asks "what angle is this cell at,
 * at progress p" once per cell per frame and writes the answer; scrolling back
 * up asks the same question and gets the mirror answer. There is no timeline to
 * rewind and nothing to desynchronise.
 *
 * ═══ THE TWO PHASES ═══════════════════════════════════════════════════════
 * Phase 1 (0 → {@link PHASE1_END}) flips only the cells where `(row + col)` is
 * EVEN, so what is left standing at the end of it is a perfect checkerboard —
 * the frame the owner asked to arrive at. Phase 2 flips the rest, on the same
 * diagonal wave, and the frame lands flat white for the section below.
 *
 * ⚠️ THE WAVE IS DIAGONAL, NOT LINEAR. A column-ordered sweep looks like a
 * wipe; the brief is a corner-to-corner front. The ordering key is therefore
 * the ANTI-DIAGONAL index `col + (rows - 1 - row)` — constant along a line
 * running bottom-left→top-right, zero at the bottom-left cell, maximal at the
 * top-right one — which is what makes the front read as a moving edge rather
 * than a moving column.
 */

/** Where the checkerboard is complete and the dissolve begins. */
export const PHASE1_END = 0.6;

/**
 * Share of the SCROLL TRACK the choreography gets. The rest is a frozen tail.
 *
 * ⚠️ THE FLIP MUST NOT STILL BE RUNNING WHEN THE FRAME UNPINS, AND BEFORE THIS
 * CONSTANT IT WAS. Measured on the real page at 1440×900: the frame unpinned at
 * scrollY 9652 with 4–6 of 96 sampled cells still blue, and the last cell did
 * not turn until 10272 — the section handed off at ~95% of its own animation.
 * Owner: *"why is the animation not finishing and then the next section loads
 * in it should be like the frame is frozen"*.
 *
 * ⛔ AND ALIGNING THE UNPIN WITH PROGRESS 1 IS NOT THE FIX, because they cannot
 * be aligned. `useScroll`'s `start start`/`end end` offsets are measured from
 * the SECTION box; the pin is a property of the STICKY CHILD, which sits
 * `--nav-height` lower — the same 56px disagreement `BrandRibbon`'s pin watcher
 * documents at the head of its track, reappearing at the tail. `100svh` and the
 * layout viewport are also not the same number on a phone with a retracting URL
 * bar. Chasing that equality means chasing two moving targets.
 *
 * So the animation simply ENDS EARLY and the frame holds. A 560svh track lets
 * the pinned frame scroll about 460svh, so 0.55 spends ~253svh on the flip and
 * leaves ~207svh of flat, frozen, all-white frame after the last card turns.
 *
 * ⚠️ THE TAIL IS SIZED AGAINST THE SECTION BELOW, NOT AGAINST THE UNPIN. First
 * try was 440svh/0.7, which put 1160px of pinned frame after the last cell — a
 * tail that satisfied "≥ one viewport" on paper and still failed on the page,
 * because `FeatureCards` has a pinned entrance of its own and a later sticky
 * element paints OVER an earlier one. Measured at 1440×900, its heading crossed
 * into the frame ~700px before its own section box began, which left one single
 * all-white frame. The tail has to outlast that entrance, not just the unpin.
 */
export const FLIP_SHARE = 0.55;

/**
 * Track progress → choreography progress. Everything past {@link FLIP_SHARE}
 * is the frozen tail and maps to 1.
 */
export function flipProgress(trackProgress: number): number {
  if (trackProgress <= 0) return 0;
  if (trackProgress >= FLIP_SHARE) return 1;
  return trackProgress / FLIP_SHARE;
}

/**
 * Share of a phase spent LAUNCHING cells, the rest being the flip itself.
 *
 * The two have to be traded against each other inside one fixed phase length:
 * spend it all on the spread and the last cell is still mid-flip when the
 * phase is over (the checkerboard never actually exists); spend too little and
 * every cell turns at once and there is no front to see. 0.7/0.3 is the value
 * that leaves a clearly travelling edge AND a settled frame at each phase
 * boundary — the last cell starts at 0.7 of the phase and finishes on its last
 * frame.
 */
const LAUNCH_SPREAD = 0.7;

/** Cell size targets. Fewer, larger cells on a phone; the choreography is identical. */
export const COMPACT_MAX_WIDTH = 640;
const WIDE_MIN_WIDTH = 1025;

/**
 * How many columns cover a frame of this width.
 *
 * The count is chosen, not derived from a target pixel size, because the cells
 * must divide the width EXACTLY — a checkerboard with a ragged last column is
 * the one artefact the eye finds instantly. `width / columns` is therefore
 * allowed to be fractional and the grid is laid out in fractions of the frame,
 * so 1440 gives 80px cells and 375 gives 46.875px ones with no remainder
 * either way.
 */
export function columnsForWidth(width: number): number {
  if (width <= COMPACT_MAX_WIDTH) return 8;
  if (width < WIDE_MIN_WIDTH) return 12;
  return 18;
}

/** Rows needed to cover `height` with square cells of side `cell`. */
export function rowsForFrame(height: number, cell: number): number {
  if (!(cell > 0)) return 1;
  return Math.max(1, Math.ceil(height / cell));
}

/**
 * Which pass a cell belongs to: 0 is the checkerboard pass, 1 the dissolve.
 *
 * EVEN `(row + col)` goes first. Which parity leads is arbitrary as long as it
 * is consistent — what matters is that the two sets are exact complements, so
 * that after phase 1 no two orthogonally adjacent cells share a colour.
 */
export function cellPhase(row: number, col: number): 0 | 1 {
  return (row + col) % 2 === 0 ? 0 : 1;
}

/**
 * The flip axis for a cell: ALWAYS the vertical axis, so every card turns
 * left-to-right. The first build alternated rows between Y and X to avoid a
 * louvre-blind look; the owner rejected that (2026-09-03: *"the white blocks
 * rotating need to be rotating from left to right not all these other
 * directions, the blocks should go diagonally but the rotations should be
 * same direction"*). The diagonal is the WAVE's job; the rotation is uniform.
 */
export function cellAxis(_row: number): "X" | "Y" {
  return "Y";
}

/**
 * The scroll window during which this cell turns, in whole-section progress.
 *
 * `start` is the brief's formula — `(col + (rows-1-row)) / (cols + rows - 2)`
 * scaled into the cell's phase — with the launch window shortened by the flip
 * duration so the phase ENDS on a settled frame rather than mid-turn.
 */
export function cellWindow(
  row: number,
  col: number,
  rows: number,
  cols: number,
): { start: number; end: number } {
  const phase = cellPhase(row, col);
  const from = phase === 0 ? 0 : PHASE1_END;
  const length = phase === 0 ? PHASE1_END : 1 - PHASE1_END;

  // `cols + rows - 2` is the anti-diagonal index of the top-right cell. A 1×1
  // grid makes it 0, so the guard keeps the ratio finite rather than NaN.
  const span = Math.max(1, cols + rows - 2);
  const diagonal = (col + (rows - 1 - row)) / span;

  const start = from + diagonal * length * LAUNCH_SPREAD;
  return { start, end: start + length * (1 - LAUNCH_SPREAD) };
}

/**
 * `easeOutBack` — the small overshoot the brief asks for.
 *
 * A linear 0→180 turn reads as a mechanism; the overshoot past 180 and the
 * settle back is what makes each cell read as a physical card being flicked.
 * Standard constants (the CSS-easing `back` pair), so the peak is ~1.10 —
 * about 198° — which is enough to see and not enough to show the front face
 * again.
 */
const BACK_C1 = 1.70158;
const BACK_C3 = BACK_C1 + 1;

export function easeOutBack(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const x = u - 1;
  return 1 + BACK_C3 * x * x * x + BACK_C1 * x * x;
}

/**
 * How far through its flip a cell is at `progress`: 0 blue, 1 white, values
 * above 1 inside the overshoot. Clamped hard at both ends so a cell that has
 * not been reached and a cell that is finished cost nothing to evaluate and
 * can never drift off their face.
 */
export function cellFlip(
  progress: number,
  row: number,
  col: number,
  rows: number,
  cols: number,
): number {
  const { start, end } = cellWindow(row, col, rows, cols);
  if (progress <= start) return 0;
  if (progress >= end) return 1;
  return easeOutBack((progress - start) / (end - start));
}

/** The rotation, in degrees, to write onto a cell at `progress`. */
export function cellAngle(
  progress: number,
  row: number,
  col: number,
  rows: number,
  cols: number,
): number {
  return 180 * cellFlip(progress, row, col, rows, cols);
}

/**
 * Which face a cell shows at `progress`. Past a quarter turn the card is
 * edge-on and the back takes over, so 90° is the switch — the same threshold
 * `backface-visibility` uses in the browser, restated here so tests can assert
 * on the FRAME rather than on an angle.
 */
export function cellIsWhite(
  progress: number,
  row: number,
  col: number,
  rows: number,
  cols: number,
): boolean {
  return cellAngle(progress, row, col, rows, cols) > 90;
}
