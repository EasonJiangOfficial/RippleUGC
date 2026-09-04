// @vitest-environment jsdom
/**
 * CHECKER FLIP — the parts a screenshot cannot prove.
 *
 * A capture at progress 0.3 shows A wave front. It cannot show that the front
 * starts at the BOTTOM-LEFT, that the ring never lets a far cell turn before a
 * near one, that every cell has finished before the hold, or that scrolling
 * back up returns the frame to exactly the blue it started on — and each of
 * those fails silently and looks fine. So the choreography is asserted here, on
 * the pure functions, and only the LOOK is judged from the harness.
 *
 * ⚠️ THE CHECKERBOARD ASSERTIONS THAT USED TO LIVE HERE WERE AMENDED, NOT
 * WEAKENED. They pinned the 2026-09-03 brief (*"until it's alternating blue and
 * white"*). The owner replaced it on 2026-09-04: *"On the square section are
 * you able to use my logo icon instead of these squares? And then once
 * everything flips over to the logo, it should look like waves ... The
 * animation should stagger all the different blocks and stuff and make it look
 * like actual waves"* — and, after seeing the diagonal wipe, *"it doesn't look
 * wave-like. I don't think they're staggered diagonally."* There is no
 * checkerboard moment any more; the frame the owner named is the finished wave
 * field, and the tests below pin that instead. A checkered FIRST PASS was asked
 * for and then taken back the same day — *"I don't like the checkered
 * turnaround thing anymore. Revert it to what you had before. Like the diagonal
 * staggering stuff."* — so one front over every cell is what is pinned.
 *
 * The render cases exist for a different reason: this section mounts on the
 * landing page, so every landing suite renders it too, and jsdom has no
 * `ResizeObserver`, no layout and no canvas context. A component that throws
 * there takes those suites down before their first expectation.
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import CheckerFlip, { TRACK_HEIGHT } from "../CheckerFlip";
import {
  FLIP_SHARE,
  FRONT_SHARE_A,
  FRONT_SHARE_B,
  TURN_SHARE_A,
  TURN_SHARE_B,
  MARK_BANDS,
  MARK_RISE,
  MARK_STROKE,
  PHASE_A_END,
  PHASE_B_START,
  RIPPLE,
  RIPPLE_MARK_D,
  STILL_AT,
  SWELL,
  amplitudeAt,
  calmWindow,
  cellBearing,
  cellCalm,
  cellJitter,
  cellMirrorX,
  cellRadius,
  cellReveal,
  cellSwell,
  columnsForWidth,
  flipProgress,
  markBands,
  markPathD,
  pointDelay,
  revealWindow,
  ringArrival,
  rippleDelay,
  rowsForFrame,
  snapEdge,
  stillWater,
  swellAt,
  turnEase,
} from "../checker-flip-grid";

/** The desktop frame: 1440 wide, 900 tall minus the 56px nav. */
const COLS = 18;
const ROWS = rowsForFrame(844, 1440 / COLS);

/** Every (row, col) of a grid, once. */
function everyCell(rows = ROWS, cols = COLS) {
  const out: { row: number; col: number }[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) out.push({ row, col });
  }
  return out;
}

/**
 * The wave field, rebuilt HERE out of {@link RIPPLE} alone — the ring's origin
 * half a cell outside the bottom-left corner, the undulation along the bearing,
 * normalised by the model's own slack. Nothing in it comes from the module
 * under test, so an assertion against it is a real comparison rather than a
 * restatement, and it is the only place the seam property can be stated
 * honestly: the field takes a POINT and carries no per-cell term, so the value
 * on a seam belongs to the seam and not to either neighbour.
 */
function fieldDelayFromConstants(x: number, y: number, rows: number, cols: number): number {
  const dx = x + 0.5;
  const dy = rows + 0.5 - y;
  const r = Math.hypot(dx, dy) / Math.hypot(cols, rows);
  const arrival =
    r + RIPPLE.undulation * Math.sin(RIPPLE.crests * Math.atan2(dy, dx) + RIPPLE.travel * r);
  const slack = RIPPLE.undulation + RIPPLE.jitter;
  return (arrival + slack) / (1 + 2 * slack);
}

describe("CheckerFlip — the grid", () => {
  /**
   * The cells must divide the width EXACTLY. A grid with a ragged last column
   * is the one artefact the eye finds instantly, so the column COUNT is chosen
   * per breakpoint and the cell size falls out of it.
   */
  it("covers the frame width exactly at every width, with square cells", () => {
    for (const width of [375, 390, 414, 640, 768, 1024, 1280, 1440, 1920]) {
      const cols = columnsForWidth(width);
      expect(Number.isInteger(cols)).toBe(true);
      expect(cols * (width / cols)).toBeCloseTo(width, 6);
    }
  });

  /** Owner's brief: a phone gets FEWER, LARGER cells, not the desktop grid. */
  it("gives a phone fewer, larger cells than a desktop", () => {
    expect(columnsForWidth(375)).toBe(8);
    expect(columnsForWidth(375)).toBeLessThan(columnsForWidth(1440));
    expect(375 / columnsForWidth(375)).toBeGreaterThan(40);
  });

  it("adds enough rows to cover the frame height", () => {
    const cell = 1440 / 18;
    expect(rowsForFrame(844, cell) * cell).toBeGreaterThanOrEqual(844);
    expect((rowsForFrame(844, cell) - 1) * cell).toBeLessThan(844);
  });

  /** A degenerate measurement must not produce NaN rows or an infinite loop. */
  it("never returns fewer than one row, even for a zero cell", () => {
    expect(rowsForFrame(844, 0)).toBe(1);
    expect(rowsForFrame(0, 80)).toBe(1);
  });
});

describe("CheckerFlip — the mark", () => {
  /**
   * THE TILING MUST JOIN. A band leaving a cell's right edge has to arrive at
   * exactly the height a band enters the neighbour — that is what turns a grid
   * of icons into continuous lines. AMENDED: this used to pin the rise of a band
   * to ONE pitch so band k joined band k-1 across a plain seam. The logo's bands
   * climb more than a pitch (owner: *"my logo is basically a square but with
   * waves in it"*), so the join is now made by MIRRORING odd columns — the
   * neighbour's edge carries the very same heights — and the rise is free to
   * match the mark. Both halves of that are pinned here.
   */
  it("rises more than a pitch, as the logo does, and joins across the mirrored seam", () => {
    expect(MARK_RISE).toBeGreaterThan(1);
    const bands = markBands(1);
    // The mirrored neighbour reads its left edge from this cell's right edge:
    // for every band that leaves at y1, one enters at exactly y1.
    const rightEnds = new Set(bands.map((b) => b.y1.toFixed(10)));
    for (const b of bands) expect(rightEnds.has(b.y1.toFixed(10))).toBe(true);
    // And every band that touches the cell is drawn: the first band omitted on
    // each side lies wholly outside the unit box, stroke included.
    const pitch = 1 / MARK_BANDS;
    const above = bands[0].y1 - pitch; // the next band up, its lowest point
    const below = bands[bands.length - 1].y0 + pitch; // the next band down, its highest
    expect(above).toBeLessThan(-MARK_STROKE / 2);
    expect(below).toBeGreaterThan(1 + MARK_STROKE / 2);
    for (const b of bands) expect(b.y0 - b.y1).toBeCloseTo(MARK_RISE * pitch, 10);
  });

  /** And the family repeats every whole cell in y, so stacked rows join too. */
  it("repeats with period 1 vertically", () => {
    const bands = markBands(1);
    const first = bands[0];
    const wrapped = bands[MARK_BANDS];
    expect(wrapped.y0).toBeCloseTo(first.y0 + 1, 10);
    expect(wrapped.y1).toBeCloseTo(first.y1 + 1, 10);
  });

  /** Odd columns are mirrored, so the joined lines are sinusoids, not a staircase. */
  it("mirrors alternate columns", () => {
    expect(cellMirrorX(0, 0)).toBe(false);
    expect(cellMirrorX(0, 1)).toBe(true);
    expect(cellMirrorX(3, 2)).toBe(false);
    expect(cellMirrorX(5, 7)).toBe(true);
  });

  /** The bands rise from lower-left to upper-right, as the logo does. */
  it("rises to the right at full amplitude and is flat at amplitude 0", () => {
    for (const { y0, y1 } of markBands(1)) expect(y1).toBeLessThan(y0);
    for (const { y0, y1 } of markBands(0)) expect(y1).toBe(y0);
  });

  /** Neighbouring bands never touch: the gap between strokes stays open. */
  it("keeps clear water between the bands", () => {
    expect(MARK_STROKE).toBeLessThan(1 / MARK_BANDS);
  });

  /** The asset: one cubic per band, in a unit box, every band touching the cell. */
  it("exports the mark as a unit-box SVG path of cubics", () => {
    expect(RIPPLE_MARK_D).toBe(markPathD(1));
    const moves = RIPPLE_MARK_D.match(/M /g) ?? [];
    const curves = RIPPLE_MARK_D.match(/C /g) ?? [];
    expect(moves.length).toBe(markBands(1).length);
    expect(curves.length).toBe(markBands(1).length);
    expect(moves.length).toBeGreaterThan(MARK_BANDS);
    for (const n of RIPPLE_MARK_D.match(/-?\d+(\.\d+)?/g) ?? []) {
      const v = Number(n);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(2);
    }
  });
});

describe("CheckerFlip — the ripple front", () => {
  /**
   * THE HEADLINE CLAUSE: the front spreads from the BOTTOM-LEFT corner. The
   * ring's origin sits just outside that corner, so the bottom-left cell is
   * the nearest and the top-right cell the farthest.
   */
  it("measures radius 0-ish at the bottom-left and 1 at the top-right", () => {
    expect(cellRadius(ROWS - 1, 0, ROWS, COLS)).toBeLessThan(0.1);
    expect(cellRadius(0, COLS - 1, ROWS, COLS)).toBeCloseTo(1, 10);
    for (const { row, col } of everyCell()) {
      const r = cellRadius(row, col, ROWS, COLS);
      expect(r).toBeGreaterThan(0);
      expect(r).toBeLessThanOrEqual(1);
    }
  });

  it("bears between 0 (along the bottom) and a quarter turn (up the left edge)", () => {
    for (const { row, col } of everyCell()) {
      const b = cellBearing(row, col, ROWS, COLS);
      expect(b).toBeGreaterThan(0);
      expect(b).toBeLessThan(Math.PI / 2);
    }
  });

  /**
   * MONOTONIC IN RADIUS. The sine along the ring must never make a farther
   * point arrive before a nearer one at the same bearing — otherwise the front
   * has holes. The bound `undulation * travel < 1` is what guarantees it, and
   * both the bound and the behaviour are asserted.
   */
  it("arrives later the farther out a point is, at every bearing", () => {
    expect(RIPPLE.undulation * RIPPLE.travel).toBeLessThan(1);
    for (let b = 0; b <= Math.PI / 2; b += Math.PI / 64) {
      let prev = -Infinity;
      for (let r = 0; r <= 1; r += 1 / 400) {
        const t = ringArrival(r, b);
        expect(t).toBeGreaterThanOrEqual(prev);
        prev = t;
      }
    }
  });

  /** And it does undulate: the arrival at a fixed radius varies with bearing. */
  it("undulates along the ring", () => {
    const along = Array.from({ length: 33 }, (_, i) => ringArrival(0.5, (i / 32) * (Math.PI / 2)));
    expect(Math.max(...along) - Math.min(...along)).toBeGreaterThan(RIPPLE.undulation);
    expect(Math.max(...along) - Math.min(...along)).toBeLessThanOrEqual(2 * RIPPLE.undulation + 1e-9);
  });

  /** Jitter is deterministic and bounded — a few percent, never a scatter. */
  it("jitters each cell by a bounded, repeatable amount", () => {
    for (const { row, col } of everyCell()) {
      const j = cellJitter(row, col);
      expect(j).toBeGreaterThanOrEqual(-1);
      expect(j).toBeLessThanOrEqual(1);
      expect(cellJitter(row, col)).toBe(j);
    }
    expect(RIPPLE.jitter).toBeLessThanOrEqual(0.05);
    // It is noise, not a constant: some cells lead, some lag.
    const signs = new Set(everyCell().map(({ row, col }) => Math.sign(cellJitter(row, col))));
    expect(signs.has(1)).toBe(true);
    expect(signs.has(-1)).toBe(true);
  });

  it("normalises every cell's delay into 0..1", () => {
    for (const { row, col } of everyCell()) {
      const d = rippleDelay(row, col, ROWS, COLS);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
    }
    // The phone grid too.
    const rows = rowsForFrame(756, 375 / 8);
    for (const { row, col } of everyCell(rows, 8)) {
      const d = rippleDelay(row, col, rows, 8);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
    }
  });

  /**
   * Owner: *"from the bottom left corner of the screen to the top right"*.
   * With undulation and jitter the very first cell may be a neighbour of the
   * corner, never something across the frame.
   */
  it("starts within two cells of the bottom-left and ends within two of the top-right", () => {
    const delays = everyCell().map((c) => ({ ...c, d: rippleDelay(c.row, c.col, ROWS, COLS) }));
    const first = delays.reduce((a, b) => (b.d < a.d ? b : a));
    const last = delays.reduce((a, b) => (b.d > a.d ? b : a));
    expect(first.col).toBeLessThanOrEqual(2);
    expect(first.row).toBeGreaterThanOrEqual(ROWS - 3);
    expect(last.row).toBeLessThanOrEqual(2);
    expect(last.col).toBeGreaterThanOrEqual(COLS - 3);
  });

  /**
   * DIAGONAL, NOT A COLUMN WIPE. Owner: *"I don't think they're staggered
   * diagonally. Maybe try that."* Cells along the bottom edge and up the left
   * edge at the same distance from the corner arrive at about the same time;
   * a column-ordered sweep would put the left edge far ahead of the bottom.
   */
  it("treats the bottom edge and the left edge alike — the front is an arc, not a column", () => {
    const along = rippleDelay(ROWS - 1, 6, ROWS, COLS); // 6 cells along the bottom
    const up = rippleDelay(ROWS - 7, 0, ROWS, COLS); // 6 cells up the left
    expect(Math.abs(along - up)).toBeLessThan(0.15);
    const acrossTop = rippleDelay(0, 6, ROWS, COLS);
    expect(acrossTop).toBeGreaterThan(along);
  });
});

describe("CheckerFlip — the three beats", () => {
  it("orders the beats: reveal, hold, calm, and leaves room for each", () => {
    expect(PHASE_A_END).toBeGreaterThan(0.3);
    expect(PHASE_B_START).toBeGreaterThan(PHASE_A_END);
    expect(PHASE_B_START - PHASE_A_END).toBeGreaterThanOrEqual(0.08);
    expect(1 - PHASE_B_START).toBeGreaterThan(0.3);
  });

  /** Owner: *"ring speed such that the front crosses the frame in ~60% of phase A"*. */
  it("lets the first front cross the frame in about 60% of phase A", () => {
    expect(FRONT_SHARE_A).toBeCloseTo(0.6, 10);
    const starts = everyCell().map(({ row, col }) => revealWindow(row, col, ROWS, COLS).start);
    expect(Math.max(...starts)).toBeLessThanOrEqual(FRONT_SHARE_A * PHASE_A_END + 1e-9);
    expect(Math.max(...starts)).toBeGreaterThan(0.5 * FRONT_SHARE_A * PHASE_A_END);
  });

  /**
   * THE FRONT IS A CREST, NOT A SMEAR. The band of cells mid-turn at once is
   * `TURN_SHARE / FRONT_SHARE` of the diagonal; when a cell's turn ran for the
   * whole remainder of the phase, two thirds of the frame was turning at once
   * and the capture read as ragged vertical bars — the state the owner saw and
   * called *"staggered but it doesn't look wave-like"*.
   */
  it("keeps the band of turning cells under a third of the diagonal, and inside the phase", () => {
    expect(TURN_SHARE_A / FRONT_SHARE_A).toBeLessThanOrEqual(1 / 3);
    expect(TURN_SHARE_B / FRONT_SHARE_B).toBeLessThanOrEqual(0.4);
    expect(FRONT_SHARE_A + TURN_SHARE_A).toBeLessThanOrEqual(1);
    expect(FRONT_SHARE_B + TURN_SHARE_B).toBeLessThanOrEqual(1);
  });

  /** EVERY cell finishes turning by the end of phase A — the field is complete before the hold. */
  it("finishes every reveal by the end of phase A and starts none before 0", () => {
    for (const { row, col } of everyCell()) {
      const w = revealWindow(row, col, ROWS, COLS);
      expect(w.start).toBeGreaterThanOrEqual(0);
      expect(w.end).toBeLessThanOrEqual(PHASE_A_END + 1e-9);
      expect(cellReveal(PHASE_A_END, row, col, ROWS, COLS)).toBe(1);
    }
  });

  /** The hold is a hold: from the end of A to the start of B nothing calms. */
  it("holds the finished wave field untouched between the phases", () => {
    for (const p of [PHASE_A_END, (PHASE_A_END + PHASE_B_START) / 2, PHASE_B_START]) {
      for (const { row, col } of everyCell()) {
        expect(cellReveal(p, row, col, ROWS, COLS)).toBe(1);
        expect(cellCalm(p, row, col, ROWS, COLS)).toBe(0);
      }
    }
  });

  /** And every cell is calm — white — by 1, none starting before phase B. */
  it("finishes every calming by 1 and starts none before phase B", () => {
    for (const { row, col } of everyCell()) {
      const w = calmWindow(row, col, ROWS, COLS);
      expect(w.start).toBeGreaterThanOrEqual(PHASE_B_START);
      expect(w.end).toBeLessThanOrEqual(1 + 1e-9);
      expect(cellCalm(1, row, col, ROWS, COLS)).toBe(1);
    }
  });

  /** The two ends of the track are the two flat frames the neighbours need. */
  it("starts every cell blue and ends every cell white", () => {
    for (const { row, col } of everyCell()) {
      expect(cellReveal(0, row, col, ROWS, COLS)).toBe(0);
      expect(cellCalm(1, row, col, ROWS, COLS)).toBe(1);
    }
    expect(stillWater(1)).toEqual({ width: 0, alpha: 0 });
  });

  /**
   * "WATER CALMS." Owner: *"you would need a way to resolve that to white"*.
   * The waves flatten FIRST — as a travelling front — and only once the whole
   * field is still water do the lines thin and then fade, frame-wide.
   *
   * AMENDED, NOT WEAKENED: this used to pin a per-cell `calmState` that
   * flattened, thinned and faded each tile on its own clock. The review
   * capture at p=0.5 showed what that is: a flat tile hard against a wavy one
   * with a step at the seam, and blue smears where unequal neighbours met —
   * not the *"actually look wave-like"* the owner asked for. The amplitude is
   * now a field (`amplitudeAt`) and the thin/fade is frame-wide
   * (`stillWater`), and the ORDER — flatten, thin, fade — is pinned as before.
   */
  it("flattens the waves before it thins the lines, and fades last", () => {
    // Flatten: the amplitude of a point goes 1 → 0 across its calm window.
    const d = pointDelay(9, 5, ROWS, COLS);
    const { start, end } = calmWindow(4.5, 8.5, ROWS, COLS);
    expect(amplitudeAt(start, d)).toBe(1);
    expect(amplitudeAt(end, d)).toBe(0);
    let prev = 1;
    for (let p = start; p <= end; p += (end - start) / 50) {
      const a = amplitudeAt(p, d);
      expect(a).toBeLessThanOrEqual(prev + 1e-12);
      prev = a;
    }
    // Nothing thins or fades until EVERY point is flat.
    expect(STILL_AT).toBeLessThan(1);
    expect(STILL_AT).toBeGreaterThan(PHASE_B_START);
    for (const { row, col } of everyCell()) {
      expect(calmWindow(row, col, ROWS, COLS).end).toBeLessThanOrEqual(STILL_AT + 1e-9);
      for (const [cr, cc] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
        expect(amplitudeAt(STILL_AT, pointDelay(col + cc, row + cr, ROWS, COLS))).toBe(0);
      }
    }
    expect(stillWater(STILL_AT)).toEqual({ width: 1, alpha: 1 });
    expect(stillWater(PHASE_B_START)).toEqual({ width: 1, alpha: 1 });
    // Then thin before fading, and both monotone to 0 at 1.
    const mid = stillWater((STILL_AT + 1) / 2);
    expect(mid.width).toBeLessThan(0.5);
    expect(mid.alpha).toBeGreaterThan(0.5);
    let prevStill = stillWater(STILL_AT);
    for (let p = STILL_AT; p <= 1; p += 0.005) {
      const s = stillWater(p);
      expect(s.width).toBeLessThanOrEqual(prevStill.width + 1e-12);
      expect(s.alpha).toBeLessThanOrEqual(prevStill.alpha + 1e-12);
      prevStill = s;
    }
    expect(stillWater(1)).toEqual({ width: 0, alpha: 0 });
    // And there is room for it: the still-water beat is not a blink.
    expect(1 - STILL_AT).toBeGreaterThanOrEqual(0.08);
  });

  /**
   * ⛔ NO STEP AT ANY SEAM, AT ANY INSTANT. The canvas samples a band's
   * amplitude at its two endpoints on the cell's edges; a neighbour sharing
   * that edge must read the identical value there, or the band steps at the
   * seam and the field is a grid of tiles again (the review's p=0.5 capture).
   * The field is continuous and jitter-free, so it does — asserted for every
   * shared edge point on the desktop and phone grids, across the calming.
   */
  it("gives two cells that share an edge the identical amplitude on it, at every instant", () => {
    for (const [rows, cols] of [[ROWS, COLS], [rowsForFrame(756, 375 / 8), 8]] as const) {
      for (let p = PHASE_B_START; p <= 1; p += 0.02) {
        for (let row = 0; row < rows; row++) {
          for (let col = 1; col < cols; col++) {
            // The seam between (row, col-1) and (row, col), at a band height.
            // ⚠️ REWRITTEN 2026-09-04, AND BOTH EARLIER FORMS WERE TAUTOLOGIES.
            // The first compared one expression with itself; the "amendment"
            // spelled the left side `col - 1 + 1`, which for an integer `col` is
            // exactly `col` in IEEE754 — still `x === x`, still passing on any
            // implementation. Respelling the arguments CANNOT fix it, because
            // the paint loop genuinely passes the same argument from both cells.
            // What actually makes the seam sound is that the field is a function
            // of the POINT with no per-cell term, so each side is compared to
            // the field rebuilt from the RIPPLE constants — and the per-cell
            // alternative is shown below to fail this very comparison.
            const py = row + 0.375;
            const onTheSeam = amplitudeAt(p, fieldDelayFromConstants(col, py, rows, cols));
            const fromLeft = amplitudeAt(p, pointDelay(col - 1 + 1, py, rows, cols));
            const fromRight = amplitudeAt(p, pointDelay(col, py, rows, cols));
            expect(fromLeft).toBe(onTheSeam);
            expect(fromRight).toBe(onTheSeam);
          }
        }
      }
      // And the field itself is continuous: a hair either side of a seam differs by a hair.
      for (let col = 1; col < cols; col++) {
        const a = pointDelay(col - 1e-6, 3.3, rows, cols);
        const b = pointDelay(col + 1e-6, 3.3, rows, cols);
        expect(Math.abs(a - b)).toBeLessThan(1e-4);
      }
    }
    // ⛔ TEETH. The comparison above is only worth running if something can
    // fail it, so here is the thing that would: a field carrying a per-cell
    // term — exactly what `rippleDelay` adds for the TURN, and what the
    // per-tile painter this replaced used for the WATER. Two neighbours read
    // such a field differently on the seam they share, neither of them reads
    // the seam's own value, and the assertions above catch all three.
    const slack = RIPPLE.undulation + RIPPLE.jitter;
    const perCellField = (row: number, cellCol: number, x: number, y: number) =>
      fieldDelayFromConstants(x, y, ROWS, COLS) +
      (RIPPLE.jitter * cellJitter(row, cellCol)) / (1 + 2 * slack);
    const seamRow = 2;
    const seamCol = 3;
    const seamY = seamRow + 0.375;
    const at = 0.75;
    const onTheSeam = amplitudeAt(at, fieldDelayFromConstants(seamCol, seamY, ROWS, COLS));
    const jitteredLeft = amplitudeAt(at, perCellField(seamRow, seamCol - 1, seamCol, seamY));
    const jitteredRight = amplitudeAt(at, perCellField(seamRow, seamCol, seamCol, seamY));
    expect(jitteredLeft).not.toBe(jitteredRight);
    expect(jitteredLeft).not.toBe(onTheSeam);
    expect(jitteredRight).not.toBe(onTheSeam);
    // …and it is a visible step, not a rounding hair: the two sides of that one
    // seam would differ by more than a percent of full amplitude.
    expect(Math.abs(jitteredLeft - jitteredRight)).toBeGreaterThan(0.01);
  });

  /** The field carries no jitter — jitter is per cell, and a per-cell offset is a step. */
  it("keeps the jitter on the cell's turn and off the continuous field", () => {
    for (const { row, col } of everyCell()) {
      const field = pointDelay(col + 0.5, row + 0.5, ROWS, COLS);
      const cellD = rippleDelay(row, col, ROWS, COLS);
      expect(Math.abs(cellD - field)).toBeLessThanOrEqual(RIPPLE.jitter / (1 + 2 * (RIPPLE.undulation + RIPPLE.jitter)) + 1e-12);
    }
    // A point's calm window is the field's, so it is reached later the farther out the point.
    let prev = -Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      const w = calmWindow(ROWS - 1 - t * (ROWS - 1), t * (COLS - 1), ROWS, COLS);
      expect(w.start).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = w.start;
    }
  });

  /** The swell heaves the FIELD as the turn passes, so it is seamless too, and settled at 1. */
  it("swells the field once behind the front, and is 1 everywhere it is not swelling", () => {
    const d = pointDelay(4, 7, ROWS, COLS);
    const end = (d * FRONT_SHARE_A + TURN_SHARE_A) * PHASE_A_END;
    expect(swellAt(end, d)).toBe(1);
    expect(swellAt(end + SWELL.width / 2, d)).toBeCloseTo(1 + SWELL.amount, 6);
    expect(swellAt(end + SWELL.width, d)).toBeCloseTo(1, 10);
    expect(amplitudeAt(PHASE_A_END, d)).toBe(1);
    expect(amplitudeAt(PHASE_B_START, d)).toBe(1);
  });

  /** The second, fainter ring: a bounded swell that trails the reveal and is gone before the calm. */
  it("swells each cell once after it turns, bounded, and never during its calming", () => {
    for (const { row, col } of everyCell()) {
      const { end } = revealWindow(row, col, ROWS, COLS);
      expect(cellSwell(end, row, col, ROWS, COLS)).toBe(1);
      const peak = cellSwell(end + SWELL.lag + SWELL.width / 2, row, col, ROWS, COLS);
      expect(peak).toBeCloseTo(1 + SWELL.amount, 6);
      expect(cellSwell(end + SWELL.lag + SWELL.width, row, col, ROWS, COLS)).toBeCloseTo(1, 10);
      const calmStart = calmWindow(row, col, ROWS, COLS).start;
      expect(end + SWELL.lag + SWELL.width).toBeLessThan(calmStart);
    }
    expect(SWELL.amount).toBeLessThanOrEqual(0.5);
  });

  /**
   * ⛔ THE TRACK ENDS ON A FROZEN FRAME. Owner: *"why is the animation not
   * finishing and then the next section loads in it should be like the frame
   * is frozen"*. Every track position from `FLIP_SHARE` on is the identical
   * all-white frame.
   */
  it("finishes the choreography with a whole frozen white tail of track left", () => {
    expect(FLIP_SHARE).toBeLessThanOrEqual(0.75);
    for (const track of [FLIP_SHARE, 0.8, 0.9, 0.99, 1]) {
      expect(flipProgress(track)).toBe(1);
      expect(stillWater(flipProgress(track))).toEqual({ width: 0, alpha: 0 });
      for (const { row, col } of everyCell()) {
        expect(cellCalm(flipProgress(track), row, col, ROWS, COLS)).toBe(1);
      }
    }
  });

  /** And the tail is the ONLY part that is frozen — the choreography runs right up to it. */
  it("keeps the choreography moving right up to the start of the tail", () => {
    expect(flipProgress(0)).toBe(0);
    expect(flipProgress(FLIP_SHARE / 2)).toBeCloseTo(0.5, 10);
    expect(flipProgress(FLIP_SHARE - 0.01)).toBeLessThan(1);
  });

  /** Progress is clamped by the browser, but a spring can overshoot it. */
  it("holds the flat frames outside 0..1", () => {
    expect(cellReveal(-0.4, 3, 4, ROWS, COLS)).toBe(0);
    expect(cellCalm(-0.4, 3, 4, ROWS, COLS)).toBe(0);
    expect(cellReveal(1.4, 3, 4, ROWS, COLS)).toBe(1);
    expect(cellCalm(1.4, 3, 4, ROWS, COLS)).toBe(1);
  });

  /**
   * Scroll-driven means REVERSIBLE. The section holds no animation state, so
   * the same progress must always give the same frame — asserted by walking up
   * and back down and comparing.
   */
  it("gives the identical frame going back up as coming down", () => {
    const steps = Array.from({ length: 41 }, (_, i) => i / 40);
    const frame = (p: number) =>
      everyCell().map(({ row, col }) => [
        cellReveal(p, row, col, ROWS, COLS),
        cellCalm(p, row, col, ROWS, COLS),
        cellSwell(p, row, col, ROWS, COLS),
      ]);
    const down = steps.map(frame);
    const up = [...steps].reverse().map(frame).reverse();
    expect(up).toEqual(down);
  });

  /**
   * AMENDED, NOT DELETED: this used to pin an `easeOutBack` overshoot on the
   * ANGLE. On the seamless tiling that overshoot opened hairline slits of
   * ground at both edges of every landing cell — measured on the 1440 capture
   * as thin vertical white lines across the finished field. Owner's brief:
   * *"cells flip about Y with a liquid ease (small overshoot ...)"*; the
   * overshoot is kept, but in the water — the angle now eases out and stops
   * exactly flat, and the tile's waves heave once as it lands (`cellSwell`).
   */
  it("eases the turn without overshooting flat, and puts the liquid overshoot in the water", () => {
    expect(turnEase(0)).toBe(0);
    expect(turnEase(1)).toBe(1);
    let prev = 0;
    for (let u = 0.01; u <= 1; u += 0.01) {
      const v = turnEase(u);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(1);
      prev = v;
    }
    // And it does not HANG a pixel short of flat: an ease-out cubic spent 46%
    // of every turn on the last 10° and left a band of hairline slots behind
    // the crest (thin dark vertical lines on the 1440 capture). The last 10%
    // of angle gets at most a quarter of the turn.
    let reach = 0;
    while (turnEase(reach) < 0.9) reach += 0.001;
    expect(1 - reach).toBeLessThanOrEqual(0.25);
    // Never past flat: no cell ever reports a reveal above 1.
    for (const p of [0.1, 0.2, 0.3, 0.44, 0.6, 1]) {
      for (const { row, col } of everyCell()) {
        expect(cellReveal(p, row, col, ROWS, COLS)).toBeLessThanOrEqual(1);
      }
    }
    // The heave starts the moment the face lands.
    expect(SWELL.lag).toBe(0);
    expect(SWELL.amount).toBeGreaterThan(0.1);
  });
});

/**
 * ═══ THE SETTLED FIELD IS ONE FIELD, NOT A GRID OF CELLS ═══════════════════
 *
 * The owner's requirement, verbatim: *"once everything flips over to the logo,
 * it should look like waves ... make it look like actual waves."* An
 * independent review measured, at devicePixelRatio 1 and on a phone, *"a light
 * 1px line ... down every cell seam through the blue bands"* — so the finished
 * tiling read as a faint grid, not as unbroken water.
 *
 * The three earlier attempts all tried to HIDE the seam (bleed the rects half a
 * pixel, square the stroke caps so a band re-paints what its neighbour's fill
 * covered). None can work: a cell edge at a fractional device pixel is a
 * COMPOSITING boundary, and the antialiasing writes a lighter pixel there
 * whatever is painted on both sides.
 *
 * So `CheckerFlip` no longer paints a settled cell at all. It unions the
 * settled cells' rects into one region — every edge through {@link snapEdge} —
 * fills it white once and strokes the wave pattern across it once, as chains of
 * cubics that run the full width of the frame. What is asserted here is the
 * arithmetic that makes that union seamless, and the band family's continuity
 * across a column boundary, which is what lets one chain replace the per-cell
 * segments without changing a pixel of the picture.
 */
describe("CheckerFlip — the settled field is one region", () => {
  /**
   * ⛔ TWO CELLS SHARING AN EDGE MUST SNAP TO THE SAME INTEGER, OR THE UNION
   * HAS AN INTERIOR BOUNDARY AND THE SEAM IS BACK. Both neighbours reach that
   * edge by the identical call, so comparing the call with itself proves
   * nothing; what is asserted instead is the TILING the union needs — whole
   * pixels, each the nearest one to the true edge, strictly increasing, every
   * cell within a pixel of its true width, the run ending exactly on the
   * canvas — on the fractional grids that produced the reported defect (375/8
   * is 46.875 css) at every device pixel ratio the component will use (it caps
   * at 3), with four broken snappers shown to fail it.
   */
  it("snaps a shared cell edge to the same whole device pixel from both sides", () => {
    /**
     * The tiling property, stated WITHOUT reference to how the snapper computes
     * anything: every edge is a whole device pixel no more than half a pixel
     * from the true geometric edge, the edges strictly increase, every cell is
     * within one pixel of its true width, and the run ends exactly on the
     * canvas the component sizes to. Because it takes the edge function as an
     * argument, a deliberately broken snapper can be fed to it below and shown
     * to fail — which is what makes a green run here a result.
     *
     * ⚠️ REWRITTEN 2026-09-04: the previous version asserted
     * `snapEdge(col + 1, …) === snapEdge(col + 1, …)`, the same call on the
     * same arguments, under a docblock claiming it proved shared edges match.
     * That was `x === x`. Two neighbours DO reach this edge by the identical
     * call, so the claim can only be carried by the tiling property itself.
     */
    const checkTiling = (
      edge: (index: number) => number,
      { cols, cell, dpr, width }: { cols: number; cell: number; dpr: number; width: number },
    ) => {
      expect(edge(0)).toBe(0);
      let prev = edge(0);
      for (let col = 0; col < cols; col++) {
        const right = edge(col + 1);
        expect(Number.isInteger(right)).toBe(true);
        // A whole pixel, and the NEAREST one to where the edge really falls —
        // so the union covers the geometry it is standing in for.
        expect(Math.abs(right - (col + 1) * cell * dpr)).toBeLessThanOrEqual(0.5);
        // Strictly forward, so no cell is empty or inverted…
        expect(right).toBeGreaterThan(prev);
        // …and none is more than a pixel off its true width, so the snapping
        // cannot drift a whole column's worth of error into one cell.
        expect(Math.abs(right - prev - cell * dpr)).toBeLessThan(1);
        prev = right;
      }
      // No gap and no overlap anywhere across the row, and the union spans
      // the whole canvas the component sizes to `Math.round(width * dpr)`.
      expect(prev).toBe(Math.round(width * dpr));
    };

    for (const [width, cols] of [[1440, 18], [375, 8], [900, 12], [1367, 18]] as const) {
      const cell = width / cols;
      for (const dpr of [1, 1.5, 2, 2.75, 3]) {
        checkTiling((index) => snapEdge(index, cell, dpr), { cols, cell, dpr, width });
      }
    }

    // ⛔ TEETH, on the fractional phone grid that produced the reported defect
    // (375 / 8 = 46.875 css, 93.75 device pixels at DPR 2). Each of these is a
    // snapper that was tried or is plausible, and each one FAILS the checks
    // above — so those checks are not vacuous.
    const phone = { cols: 8, cell: 375 / 8, dpr: 2, width: 375 };
    const trueEdge = (index: number) => index * phone.cell * phone.dpr;
    // (a) The per-cell painter this replaced: every cell rounds its own origin
    //     and its own width, so a cell's right edge and its neighbour's left
    //     edge drift apart — the 1px seam the review photographed.
    expect(() =>
      checkTiling(
        (index) => (index === 0 ? 0 : Math.round(trueEdge(index - 1)) + Math.round(phone.cell * phone.dpr)),
        phone,
      ),
    ).toThrow();
    // (b) A snap that is a whole pixel but off by 0.4 of one.
    expect(() => checkTiling((index) => Math.round(trueEdge(index) + 0.4), phone)).toThrow();
    // (c) Truncation instead of rounding.
    expect(() => checkTiling((index) => Math.floor(trueEdge(index)), phone)).toThrow();
    // (d) No snapping at all — the fractional edges that composite as a seam.
    expect(() => checkTiling(trueEdge, phone)).toThrow();
  });

  /**
   * ⛔ THE GLOBAL CHAIN AND A TURNING CELL MUST DRAW THE SAME BAND. A cell
   * finishing its turn joins the field on the next frame, so if the two
   * disagreed the field would twitch at every cell as the front passed.
   *
   * The chain's height at column boundary `j` is `centre ± amp·rise/2`, the
   * sign alternating because odd columns show the mark mirrored
   * ({@link cellMirrorX}). This restates, from the grid module alone, what the
   * paint loop computes for a cell and asserts the chain agrees at both of the
   * cell's edges — for a mirrored cell and an unmirrored one.
   */
  it("gives the global chain and a single cell the identical band heights at every column boundary", () => {
    const rows = ROWS;
    const cols = COLS;
    const pitch = 1 / MARK_BANDS;
    const rise = MARK_RISE * pitch;
    const p = 0.72;
    /** The chain's height at boundary `j` for the band centred at `centre`. */
    const chain = (j: number, centre: number) => {
      const amp = amplitudeAt(p, pointDelay(j, centre, rows, cols));
      return centre + (j % 2 === 0 ? amp : -amp) * rise * 0.5;
    };
    for (let col = 0; col < cols; col++) {
      const mirrored = cellMirrorX(0, col);
      for (let row = 0; row < rows; row++) {
        for (let band = 0; band < MARK_BANDS; band++) {
          const centre = row + (band + 0.5) * pitch;
          // What the cell computes: `left`/`right` are its two endpoint
          // amplitudes, swapped when the cell is mirrored because unit x=0 is
          // then the screen-RIGHT edge.
          const left = amplitudeAt(p, pointDelay(col, centre, rows, cols));
          const right = amplitudeAt(p, pointDelay(col + 1, centre, rows, cols));
          const a0 = mirrored ? right : left;
          const a1 = mirrored ? left : right;
          const y0 = centre + (a0 * rise) / 2;
          const y1 = centre - (a1 * rise) / 2;
          // Screen-left and screen-right heights of that cell's band...
          const screenLeft = mirrored ? y1 : y0;
          const screenRight = mirrored ? y0 : y1;
          // ...are exactly the chain's at those two boundaries.
          expect(screenLeft).toBeCloseTo(chain(col, centre), 12);
          expect(screenRight).toBeCloseTo(chain(col + 1, centre), 12);
        }
      }
    }
  });

  /**
   * ⛔ THE CALMING IS A FIELD, AND NO PAIR OF NEIGHBOURS MAY DIFFER BY A WHOLE
   * AMPLITUDE STEP. Measured over the whole calming on both grids, the change
   * across ONE cell width falls off with distance from the ripple's origin:
   *
   *     r=1  0.58    r=2  0.39    r=3  0.34    r=5  0.27    r≥6  ≤ 0.26
   *
   * i.e. the front is eased over about 1.7 cell widths in the single worst
   * cell and 4 to 6 everywhere else. The corner is steep for a reason that is
   * geometry, not a bug: the ring's undulation is a sine of the BEARING, and a
   * point one cell from the origin subtends nearly a radian of bearing against
   * its neighbour. It is still a CONTINUOUS field — a band leaves a cell at
   * exactly the height it enters the next — which is the property that matters;
   * the per-cell build this replaced could differ by a whole step of 1.
   *
   * The bounds are ceilings with headroom over the measurements, not the
   * measurements themselves, so tuning the ripple does not fail this.
   */
  it("eases the calming over cell widths, never a step from one cell to the next", () => {
    for (const [rows, cols] of [[ROWS, COLS], [rowsForFrame(756, 375 / 8), 8]] as const) {
      let worst = 0;
      let worstFar = 0;
      for (let p = PHASE_B_START; p <= 1; p += 0.01) {
        for (let y = 0; y <= rows; y += 0.25) {
          for (let x = 0; x < cols; x++) {
            const d = Math.abs(
              amplitudeAt(p, pointDelay(x, y, rows, cols)) -
                amplitudeAt(p, pointDelay(x + 1, y, rows, cols)),
            );
            if (d > worst) worst = d;
            // "Far" is more than three cells from the ripple origin, which sits
            // half a cell outside the bottom-left corner.
            if (Math.hypot(x + 1, rows - y) > 5 && d > worstFar) worstFar = d;
          }
        }
      }
      expect(worst).toBeLessThan(0.65);
      expect(worstFar).toBeLessThan(0.3);
      // And nowhere near a whole step, which is what a per-cell amplitude gave.
      expect(worst).toBeLessThan(1);
    }
  });

  /**
   * ⛔ AND IT NEVER RE-STIFFENS. Along any straight line out from the origin the
   * amplitude only falls once the calm has reached it, so the flattening reads
   * as one front passing rather than as water that calms and heaves again.
   */
  it("only ever flattens, once the calm has reached a point", () => {
    for (const delay of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      let prev = amplitudeAt(PHASE_B_START, delay);
      expect(prev).toBe(1);
      for (let p = PHASE_B_START; p <= STILL_AT; p += 0.005) {
        const a = amplitudeAt(p, delay);
        expect(a).toBeLessThanOrEqual(prev + 1e-12);
        prev = a;
      }
      expect(amplitudeAt(STILL_AT, delay)).toBe(0);
    }
  });
});

describe("CheckerFlip — the component", () => {
  /**
   * ⚠️ jsdom HAS NO `ResizeObserver`, NO LAYOUT AND NO CANVAS CONTEXT. The
   * landing page mounts this section, so every landing suite renders it; an
   * unguarded `new ResizeObserver` or `getContext` call there takes those
   * suites down before their first expectation.
   */
  const stubResizeObserver = () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  };

  it("renders in a DOM with no layout, no ResizeObserver and no canvas context", () => {
    stubResizeObserver();
    expect(() => render(<CheckerFlip />)).not.toThrow();
  });

  it("draws on one canvas, not a grid of nodes", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    expect(container.querySelectorAll("canvas").length).toBe(1);
  });

  /**
   * ⚠️ THE TOKEN IS `--landing-deep`, NOT `--landing-blue`, SINCE 2026-09-04.
   * Owner: *"for the ribon section as you scroll down it gets darker as if
   * you're going deeper and deeper into the sea"*. The ribbon's frame now ends
   * its descent on `--landing-deep`, and its last pinned frame is this
   * section's first, so a drift between the two is a seam across the full
   * width exactly as Klein-versus-Klein used to be.
   */
  it("paints the pinned FRAME the deep water, falling back to its literal", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    const style = container.querySelector("section > div")?.getAttribute("style") ?? "";
    expect(style).toContain("--landing-deep");
    expect(style.toLowerCase()).toContain("#00216f");
  });

  /**
   * ⛔ THE BLUE IS ON THE FRAME AND THE SECTION IS TRANSPARENT, AND SWAPPING
   * THEM BACK IS A REGRESSION — the section carries a negative top margin so it
   * overlaps the tail of the ribbon; a background on the section would slide up
   * over the ribbon and wipe it out from the bottom.
   */
  it("keeps the section transparent and overlaps the section above", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    const style = container.querySelector("section")?.getAttribute("style") ?? "";
    expect(style).not.toContain("background");
    expect(style).toContain("margin-top");
    expect(style).toContain("100svh");
    expect(style).toContain("--nav-height");
  });

  /** The pin handoff only works if this frame is the same height as the one above it. */
  it("pins one frame tall, under the nav", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    const frame = container.querySelector("section > div");
    expect(frame?.className).toContain("sticky");
    expect(frame?.className).toContain("top-[var(--nav-height)]");
    expect(frame?.className).toContain("h-[calc(100svh-var(--nav-height))]");
  });

  /**
   * ⛔ AND IT PAINTS NOTHING UNTIL IT IS PINNED. The watcher's test is the
   * frame's OWN RECT — `top <= nav` — because `scrollYProgress` is still
   * clamped to 0 for the 56px after the pin. jsdom reports every rect as 0×0,
   * i.e. permanently pinned, so the approach state needs the rect stubbed.
   */
  it("holds the frame invisible while it is still approaching the pin", () => {
    stubResizeObserver();
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({ top: 500, width: 0, height: 0 } as DOMRect);
    try {
      const { container } = render(<CheckerFlip />);
      const frame = container.querySelector("section > div") as HTMLElement;
      expect(frame.style.opacity).toBe("0");
    } finally {
      rect.mockRestore();
    }
  });

  /**
   * ⛔ THE TAIL IS WHAT `FeatureCards` STANDS ON. It derives its 190svh overlap
   * ceiling from these two exports and pulls itself up onto the frozen frame by
   * that much; the tail must stay ≥ 190svh plus the margin that guarantees the
   * last cell has calmed before the first card lands.
   */
  it("leaves a frozen white tail long enough for the cards' 190svh overlap, with margin", () => {
    const track = Number.parseFloat(TRACK_HEIGHT);
    expect(TRACK_HEIGHT.endsWith("svh")).toBe(true);
    expect((1 - FLIP_SHARE) * (track - 100)).toBeGreaterThanOrEqual(205);
  });

  /** The harness path drops the track and the pin so a frame can be captured. */
  it("renders one static, visible frame when driven by a progress value", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip progressOverride={0.45} />);
    const section = container.querySelector("section");
    const frame = container.querySelector("section > div");
    expect(section?.getAttribute("style")).not.toContain("margin-top");
    expect(frame?.className).not.toContain("sticky");
    expect(frame?.getAttribute("style")).toContain("opacity: 1");
  });

  /**
   * ═══ THE PROOF THAT A SETTLED CELL IS NOT PAINTED ══════════════════════════
   *
   * ⛔ ONE FILL AND ONE STROKE FOR THE WHOLE SETTLED FRAME. This is the
   * regression guard for the seam the owner's reviewer kept finding: if a
   * future edit goes back to painting each settled cell — its own rect, its own
   * four band segments, its own clip — this counts ~200 of each instead of one,
   * and the hairline comes back at devicePixelRatio 1 and on the phone however
   * the rects are bled.
   *
   * jsdom has no canvas, so the 2D context is a recorder. The frame is driven
   * to the HOLD: track progress `PHASE_A_END * FLIP_SHARE` and a hair more, i.e.
   * the beat where every cell has turned and the calming has not started.
   */
  it("paints the settled frame as one fill and one stroke, not one per cell", () => {
    stubResizeObserver();
    const calls: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === "canvas") return undefined;
          return (...args: unknown[]) => {
            calls.push(prop);
            void args;
          };
        },
        set: () => true,
      },
    );
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      top: 0,
      left: 0,
      width: 1440,
      height: 844,
    } as DOMRect);
    try {
      const hold = (PHASE_A_END + (PHASE_B_START - PHASE_A_END) / 2) * FLIP_SHARE;
      render(<CheckerFlip progressOverride={hold} />);
      const count = (name: string) => calls.filter((c) => c === name).length;
      // The grid this frame would have used, had it been drawn per cell.
      const cells = COLS * rowsForFrame(844, 1440 / COLS);
      expect(cells).toBeGreaterThan(150);
      // The ground, then the pattern. Nothing else.
      expect(count("fillRect")).toBe(1);
      expect(count("stroke")).toBe(1);
      // ⛔ NO per-cell white face, and NO per-cell clip. Once every cell has
      // settled the union IS the frame, so the clip is skipped entirely.
      expect(count("fill")).toBe(0);
      expect(count("clip")).toBe(0);
      // One save/restore for the field, not one per cell.
      expect(count("save")).toBe(1);
      expect(count("restore")).toBe(1);
      // And the bands really are chains across the frame: one `moveTo` per
      // band, `COLS` curves after it — not one `moveTo` per band per cell.
      expect(count("moveTo")).toBe(rowsForFrame(844, 1440 / COLS) * MARK_BANDS + (markBands(1).length - MARK_BANDS));
      expect(count("bezierCurveTo")).toBe(count("moveTo") * COLS);
    } finally {
      rect.mockRestore();
      getContext.mockRestore();
    }
  });

  /** Decorative by definition: ~200 turning tiles are noise to a screen reader. */
  it("is hidden from assistive technology", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    expect(container.querySelector("section")?.getAttribute("aria-hidden")).toBe("true");
  });
});
