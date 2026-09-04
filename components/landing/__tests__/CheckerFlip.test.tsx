// @vitest-environment jsdom
/**
 * CHECKER FLIP — the parts a screenshot cannot prove.
 *
 * A capture at progress 0.3 shows A wave front. It cannot show that the front
 * starts at the BOTTOM-LEFT rather than the bottom-right, that phase 1 left
 * every odd cell alone, or that scrolling back up returns the frame to exactly
 * the blue it started on — and each of those fails silently and looks fine.
 * So the choreography is asserted here, on the pure functions, and only the
 * LOOK is judged from the harness.
 *
 * The render cases exist for a different reason: this section mounts on the
 * landing page, so every landing suite renders it too, and jsdom has no
 * `ResizeObserver` and no layout. A component that throws there takes those
 * suites down before their first expectation — the exact failure mode
 * `BrandRibbon` shipped twice.
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import CheckerFlip, { TRACK_HEIGHT } from "../CheckerFlip";
import {
  FLIP_SHARE,
  PHASE1_END,
  cellAngle,
  cellAxis,
  cellFlip,
  cellIsWhite,
  cellPhase,
  cellWindow,
  columnsForWidth,
  easeOutBack,
  flipProgress,
  rowsForFrame,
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

describe("CheckerFlip — the grid", () => {
  /**
   * The cells must divide the width EXACTLY. A checkerboard with a ragged last
   * column is the one artefact the eye finds instantly, so the column COUNT is
   * chosen per breakpoint and the cell size falls out of it — never the other
   * way round.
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

  /**
   * Every row flips about the SAME (vertical) axis — left to right. Owner,
   * 2026-09-03: *"the rotations should be same direction"*; the earlier
   * row-alternating axis was rejected.
   */
  it("flips every row about the same vertical axis", () => {
    expect(cellAxis(0)).toBe("Y");
    expect(cellAxis(1)).toBe("Y");
    expect(cellAxis(2)).toBe("Y");
  });
});

describe("CheckerFlip — the diagonal wave", () => {
  /**
   * THE HEADLINE CLAUSE OF THE BRIEF: *"from the bottom left corner of the
   * screen to the top right"*. Bottom-left is `row = rows-1, col = 0`;
   * top-right is `row = 0, col = cols-1`. Both are phase-0 cells only when the
   * parities line up, so the assertion is made WITHIN each phase.
   */
  it("starts the phase-1 wave at the bottom-left and ends it at the top-right", () => {
    const phase0 = everyCell().filter(({ row, col }) => cellPhase(row, col) === 0);
    const starts = phase0.map(({ row, col }) => ({
      row,
      col,
      start: cellWindow(row, col, ROWS, COLS).start,
    }));

    const first = starts.reduce((a, b) => (b.start < a.start ? b : a));
    const last = starts.reduce((a, b) => (b.start > a.start ? b : a));

    // Bottom-left: the largest row index, the smallest column index.
    expect(first.col).toBe(0);
    expect(first.row).toBe(ROWS - 1);
    // Top-right: row 0, the largest column index of that parity.
    expect(last.row).toBe(0);
    expect(last.col).toBeGreaterThanOrEqual(COLS - 2);
  });

  it("starts the phase-2 wave at the bottom-left and ends it at the top-right", () => {
    const phase1 = everyCell().filter(({ row, col }) => cellPhase(row, col) === 1);
    const starts = phase1.map(({ row, col }) => ({
      row,
      col,
      start: cellWindow(row, col, ROWS, COLS).start,
    }));

    const first = starts.reduce((a, b) => (b.start < a.start ? b : a));
    const last = starts.reduce((a, b) => (b.start > a.start ? b : a));

    expect(first.col).toBeLessThanOrEqual(1);
    expect(first.row).toBeGreaterThanOrEqual(ROWS - 2);
    expect(last.row).toBeLessThanOrEqual(1);
    expect(last.col).toBeGreaterThanOrEqual(COLS - 2);
  });

  /**
   * The front is an ANTI-DIAGONAL, not a column wipe: every cell on one
   * bottom-left→top-right line launches together, and a cell one step further
   * out always launches later. A column-ordered sweep would satisfy "left
   * before right" and still look like a wipe, so the ordering key itself is
   * what gets asserted.
   */
  it("launches cells in anti-diagonal order, ties included", () => {
    for (const phase of [0, 1] as const) {
      const cells = everyCell().filter(({ row, col }) => cellPhase(row, col) === phase);
      for (const a of cells) {
        for (const b of cells) {
          const da = a.col + (ROWS - 1 - a.row);
          const db = b.col + (ROWS - 1 - b.row);
          const sa = cellWindow(a.row, a.col, ROWS, COLS).start;
          const sb = cellWindow(b.row, b.col, ROWS, COLS).start;
          if (da === db) expect(sa).toBeCloseTo(sb, 10);
          if (da < db) expect(sa).toBeLessThan(sb);
        }
      }
    }
  });

  /** A 1×1 grid makes the anti-diagonal span zero. It must not divide by it. */
  it("survives a one-cell grid without producing NaN", () => {
    const w = cellWindow(0, 0, 1, 1);
    expect(Number.isFinite(w.start)).toBe(true);
    expect(Number.isFinite(w.end)).toBe(true);
  });
});

describe("CheckerFlip — the two phases", () => {
  /** Phase 1 touches ONLY the even cells. Nothing else may move before 0.6. */
  it("moves only the even cells during phase 1", () => {
    const moved = everyCell().filter(
      ({ row, col }) => cellFlip(PHASE1_END - 1e-9, row, col, ROWS, COLS) > 0,
    );
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.every(({ row, col }) => cellPhase(row, col) === 0)).toBe(true);
  });

  /**
   * AND IT FINISHES THEM. The frame at 0.6 is the one the owner named — *"until
   * it's alternating blue and white"* — so every even cell must be fully turned
   * by then, not merely started. A launch window that overran the phase would
   * leave the checkerboard mid-flip and the moment would never exist.
   */
  it("lands a perfect checkerboard exactly at the end of phase 1", () => {
    for (const { row, col } of everyCell()) {
      const white = cellIsWhite(PHASE1_END, row, col, ROWS, COLS);
      expect(white).toBe(cellPhase(row, col) === 0);
    }
  });

  /** No two orthogonal neighbours share a face at the checkerboard moment. */
  it("leaves no two adjacent cells the same colour at the checkerboard", () => {
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        const me = cellIsWhite(PHASE1_END, row, col, ROWS, COLS);
        if (col + 1 < COLS) {
          expect(cellIsWhite(PHASE1_END, row, col + 1, ROWS, COLS)).toBe(!me);
        }
        if (row + 1 < ROWS) {
          expect(cellIsWhite(PHASE1_END, row + 1, col, ROWS, COLS)).toBe(!me);
        }
      }
    }
  });

  /** Phase 2 moves only the cells phase 1 left standing. */
  it("moves only the odd cells during phase 2", () => {
    const moved = everyCell().filter(({ row, col }) => {
      const a = cellFlip(PHASE1_END, row, col, ROWS, COLS);
      const b = cellFlip(1, row, col, ROWS, COLS);
      return b !== a;
    });
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.every(({ row, col }) => cellPhase(row, col) === 1)).toBe(true);
  });

  /** The two ends of the track are the two flat frames the neighbours need. */
  it("starts every cell blue and ends every cell white", () => {
    for (const { row, col } of everyCell()) {
      expect(cellAngle(0, row, col, ROWS, COLS)).toBe(0);
      expect(cellIsWhite(0, row, col, ROWS, COLS)).toBe(false);
      expect(cellAngle(1, row, col, ROWS, COLS)).toBe(180);
      expect(cellIsWhite(1, row, col, ROWS, COLS)).toBe(true);
    }
  });

  /**
   * ⛔ THE TRACK ENDS ON A FROZEN FRAME, AND THAT IS THE OWNER'S BUG.
   *
   * Measured on the real page before `FLIP_SHARE` existed: the pinned frame
   * unpinned at scrollY 9652 with 4–6 of 96 cells still blue, and the last one
   * did not turn until 10272 — the section handed off mid-animation. Owner:
   * *"why is the animation not finishing and then the next section loads in it
   * should be like the frame is frozen"*.
   *
   * The unpin cannot be aligned with progress 1 (the offsets are measured from
   * the section, the pin from the sticky child a nav-height lower), so the
   * animation ends EARLY instead and the frame holds. Every track position from
   * `FLIP_SHARE` on must therefore be the identical all-white frame.
   */
  it("finishes the flip with a whole frozen white tail of track left", () => {
    expect(FLIP_SHARE).toBeLessThanOrEqual(0.75);
    for (const track of [FLIP_SHARE, 0.8, 0.9, 0.99, 1]) {
      expect(flipProgress(track)).toBe(1);
      for (const { row, col } of everyCell()) {
        expect(cellAngle(flipProgress(track), row, col, ROWS, COLS)).toBe(180);
      }
    }
  });

  /** And the tail is the ONLY part that is frozen — the flip still runs before it. */
  it("keeps the choreography moving right up to the start of the tail", () => {
    expect(flipProgress(0)).toBe(0);
    expect(flipProgress(FLIP_SHARE / 2)).toBeCloseTo(0.5, 10);
    expect(flipProgress(FLIP_SHARE - 0.01)).toBeLessThan(1);
    // The checkerboard moment is inside the flip, not in the tail.
    expect(PHASE1_END * FLIP_SHARE).toBeLessThan(FLIP_SHARE);
  });

  /** Progress is clamped by the browser, but a spring can overshoot it. */
  it("holds the flat frames outside 0..1", () => {
    expect(cellAngle(-0.4, 3, 4, ROWS, COLS)).toBe(0);
    expect(cellAngle(1.4, 3, 4, ROWS, COLS)).toBe(180);
  });

  /**
   * Scroll-driven means REVERSIBLE. The section holds no animation state, so
   * the same progress must always give the same frame — asserted by walking
   * up and back down and comparing.
   */
  it("gives the identical frame going back up as coming down", () => {
    const steps = Array.from({ length: 41 }, (_, i) => i / 40);
    const down = steps.map((p) =>
      everyCell().map(({ row, col }) => cellAngle(p, row, col, ROWS, COLS)),
    );
    // Re-evaluate in the reverse order. A stateless section cannot notice.
    const up = [...steps]
      .reverse()
      .map((p) => everyCell().map(({ row, col }) => cellAngle(p, row, col, ROWS, COLS)))
      .reverse();
    expect(up).toEqual(down);
  });

  /** The overshoot is real, bounded, and never shows the front face again. */
  it("overshoots past a half turn and settles back on it", () => {
    const peak = Math.max(
      ...Array.from({ length: 101 }, (_, i) => easeOutBack(i / 100)),
    );
    expect(peak).toBeGreaterThan(1.02);
    expect(peak).toBeLessThan(1.15);
    expect(easeOutBack(0)).toBe(0);
    expect(easeOutBack(1)).toBe(1);
    expect(180 * peak).toBeLessThan(270);
  });
});

describe("CheckerFlip — the component", () => {
  /**
   * ⚠️ jsdom HAS NO `ResizeObserver`. The landing page mounts this section, so
   * every landing suite renders it; an unguarded `new ResizeObserver` throws
   * and takes those suites down before their first expectation. The stub here
   * is what a real browser provides, and the render must survive its absence
   * of layout (every rect is 0×0, so no grid is ever measured).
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

  it("renders in a DOM with no layout and no ResizeObserver support", () => {
    stubResizeObserver();
    expect(() => render(<CheckerFlip />)).not.toThrow();
  });

  /**
   * The section above ends by flooding the viewport with the same blue, so a
   * drift between the two values is a seam across the full width. Both read
   * the one token, and the literal fallback stays Klein.
   */
  it("paints the pinned FRAME the shared landing blue, falling back to Klein", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    const style = container.querySelector("section > div")?.getAttribute("style") ?? "";
    expect(style).toContain("--landing-blue");
    expect(style.toLowerCase()).toContain("#002fa7");
  });

  /**
   * ⛔ THE BLUE IS ON THE FRAME AND THE SECTION IS TRANSPARENT, AND SWAPPING
   * THEM BACK IS A REGRESSION — the same rule `BrandRibbon` records. The
   * section carries a negative top margin so it overlaps the tail of the
   * ribbon; a background on the section would slide up over the ribbon and
   * wipe it out from the bottom.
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

  /**
   * The pin handoff only works if this frame is the same height as the one
   * above it and pins to the same offset. Both are read from the one nav token.
   */
  it("pins one frame tall, under the nav", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    const frame = container.querySelector("section > div");
    expect(frame?.className).toContain("sticky");
    expect(frame?.className).toContain("top-[var(--nav-height)]");
    expect(frame?.className).toContain("h-[calc(100svh-var(--nav-height))]");
  });

  /**
   * ⛔ AND IT PAINTS NOTHING UNTIL IT IS PINNED. The overlap puts this box over
   * the tail of the ribbon and this element paints later, so blue here before
   * the pin would slide UP over the ribbon and wipe it out from the bottom.
   * The watcher's test is the frame's OWN RECT — `top <= nav` — because
   * `scrollYProgress` is still clamped to 0 for the 56px after the pin.
   *
   * jsdom reports every rect as 0×0, i.e. permanently pinned, so the approach
   * state is only reachable with the rect stubbed.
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
   * The tail has to be worth something: at least a full viewport of frozen
   * frame for the feature cards to load into. A pinned frame of `100svh - nav`
   * inside a track of `T` can scroll `T - 100svh`, so the tail is
   * `(1 - FLIP_SHARE) * (T - 100)` svh.
   */
  it("leaves at least one viewport of frozen frame at the end of the track", () => {
    const track = Number.parseFloat(TRACK_HEIGHT);
    expect(TRACK_HEIGHT.endsWith("svh")).toBe(true);
    expect((1 - FLIP_SHARE) * (track - 100)).toBeGreaterThanOrEqual(100);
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

  /** Decorative by definition: ~200 blank squares are noise to a screen reader. */
  it("is hidden from assistive technology", () => {
    stubResizeObserver();
    const { container } = render(<CheckerFlip />);
    expect(container.querySelector("section")?.getAttribute("aria-hidden")).toBe("true");
  });
});
