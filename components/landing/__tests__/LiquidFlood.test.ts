/**
 * The flood's four load-bearing promises, asserted headlessly.
 *
 * WHY THESE FOUR AND NOT A SNAPSHOT. The look of the water is judged from
 * screenshots, by a person, because no assertion can tell you whether
 * something reads as liquid. What CAN be pinned mechanically is everything a
 * scroll-driven simulation gets wrong silently:
 *
 *   1. IT IS THE SAME WATER EVERY TIME. Scroll is reversible and a visitor
 *      will run the section backwards. A solver that consumed a frame clock,
 *      or iterated its neighbours in hash-insertion order, would drift — and
 *      drift in a background effect is invisible in review and obvious in use.
 *   2. FRAME 0 IS THE PLAIN SPLIT. The section owner has already caught one
 *      renderer putting a wedge of blue into the white panel four viewports
 *      before the transition starts (*"why is there already a corner poking
 *      out"*). The packed block must cover the blue rectangle and nothing
 *      outside it.
 *   3. FRAME 1 IS EVERYTHING. The section hands off to a flat blue one, so a
 *      flood that stops 30px short of the top leaves a white seam between two
 *      sections.
 *   4. SCRUBBING BACK IS O(1). The keyframe cache is the only reason a
 *      backwards scroll does not re-integrate the whole run on one frame, and
 *      a cache that silently stopped being hit would show up as jank, not as
 *      an error.
 *
 * `node` environment on purpose: the solver has no DOM in it, which is the
 * point of it living in its own module.
 */
import { describe, expect, it } from "vitest";
import {
  coverage,
  createFluid,
  floorY,
  KEYFRAME_STRIDE,
  stateAt,
  TOTAL_STEPS,
  wallTop,
  warm,
  type FluidConfig,
} from "../liquid-flood-sim";
import {
  derivePalette,
  flatAlpha,
  rigidAlpha,
} from "../liquid-flood-paint";

const WIDE: FluidConfig = {
  width: 1440,
  height: 844,
  blockX: 720,
  blockY: 0,
  stacked: false,
  particleCount: 700,
};

const STACKED: FluidConfig = {
  width: 390,
  height: 844,
  blockX: 0,
  blockY: 338,
  stacked: true,
  particleCount: 400,
};

/** Every position and velocity, so a comparison cannot pass on positions while
 *  the momentum has quietly diverged. */
function fingerprint(cfg: FluidConfig, p: number): number[] {
  const f = createFluid(cfg);
  stateAt(f, p);
  return [...f.x, ...f.y, ...f.vx, ...f.vy];
}

describe("the flood is the same water every time", () => {
  it("gives bit-identical state for the same progress, run twice", () => {
    expect(fingerprint(WIDE, 0.42)).toEqual(fingerprint(WIDE, 0.42));
  });

  it("gives the same state whether progress was reached forwards or by scrubbing back", () => {
    const forward = fingerprint(WIDE, 0.4);

    // Overshoot, then come back — the path a visitor takes when they scroll
    // past the section and return to it.
    const f = createFluid(WIDE);
    for (const p of [0.1, 0.3, 0.55, 0.8, 0.62, 0.4]) stateAt(f, p);
    const scrubbed = [...f.x, ...f.y, ...f.vx, ...f.vy];

    expect(scrubbed).toEqual(forward);
  });

  it("never produces a non-finite position, at any point on the track", () => {
    const f = createFluid(WIDE);
    for (let p = 0; p <= 1.0001; p += 0.05) {
      stateAt(f, Math.min(1, p));
      for (let i = 0; i < f.n; i++) {
        expect(Number.isFinite(f.x[i]) && Number.isFinite(f.y[i])).toBe(true);
      }
    }
  });
});

describe("frame 0 is the plain 50/50 split", () => {
  it("draws nothing at all at progress 0, and the whole rectangle just after", () => {
    expect(rigidAlpha(0)).toBe(1);
    expect(rigidAlpha(0.001)).toBeGreaterThan(0.9);
    expect(rigidAlpha(1)).toBe(0);
  });

  it("packs the block to cover its own rectangle and nothing outside it", () => {
    const f = createFluid(WIDE);
    stateAt(f, 0);
    const COLS = 48;
    const ROWS = 30;
    // One lattice pitch: the furthest any point inside the packing can be from
    // a particle is pitch/√2, so this covers the interior without reaching
    // meaningfully beyond the outermost row.
    const cover = coverage(f, COLS, ROWS, f.spacing);
    const cw = WIDE.width / COLS;
    const ch = WIDE.height / ROWS;
    // Tolerance: the isoline legitimately sits within about a pitch of the
    // rectangle's edge, so the band either side of the seam is not asserted.
    const slack = f.spacing * 1.6;

    let inside = 0;
    let outside = 0;
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < COLS; i++) {
        const x = (i + 0.5) * cw;
        const y = (j + 0.5) * ch;
        const covered = cover[j * COLS + i] > 0;
        if (x > WIDE.blockX + slack) {
          expect(covered).toBe(true);
          inside++;
        } else if (x < WIDE.blockX - slack) {
          expect(covered).toBe(false);
          outside++;
        }
      }
    }
    expect(inside).toBeGreaterThan(300);
    expect(outside).toBeGreaterThan(300);
  });

  it("holds the block against the dam for the first few steps", () => {
    // The dam covers the block's full height until it starts to drop, so
    // nothing can be on the white side before it does.
    expect(wallTop(0, WIDE)).toBeLessThanOrEqual(WIDE.blockY);
    expect(wallTop(TOTAL_STEPS, WIDE)).toBeGreaterThan(WIDE.height);
  });
});

describe("frame 1 is flat, full-bleed blue", () => {
  it("crossfades to the solid fill over the last few per cent", () => {
    expect(flatAlpha(0.5)).toBe(0);
    expect(flatAlpha(1)).toBe(1);
  });

  it("has raised the waterline above the top of the frame", () => {
    const f = createFluid(WIDE);
    stateAt(f, 1);
    // Everything below the floor is painted solid, and the slab of water rides
    // on top of it; together they must clear the top of the frame.
    const surfaceY = floorY(f.step, WIDE, f.poolDepth) - f.poolDepth;
    expect(surfaceY).toBeLessThan(0);
  });

  it("covers every cell of the frame", () => {
    const f = createFluid(WIDE);
    stateAt(f, 1);
    const cover = coverage(f, 40, 24, f.spacing);
    expect([...cover].every((v) => v > 0)).toBe(true);
  });
});

describe("scrubbing backwards is O(1)", () => {
  it("integrates at most one keyframe stride, wherever it lands", () => {
    const f = createFluid(WIDE);
    let guard = 0;
    while (!warm(f, 40) && guard++ < 200);
    expect(f.keyHigh * KEYFRAME_STRIDE).toBe(TOTAL_STEPS);

    for (const p of [0.97, 0.31, 0.88, 0.04, 0.5, 0.13, 0.76]) {
      stateAt(f, p);
      expect(f.lastCost).toBeLessThanOrEqual(KEYFRAME_STRIDE);
    }
  });

  it("leaves the visible state exactly where warming found it", () => {
    const f = createFluid(WIDE);
    stateAt(f, 0.2);
    const before = [...f.x, ...f.y];
    warm(f, 30);
    expect([...f.x, ...f.y]).toEqual(before);
  });
});

describe("the stacked (narrow) layout", () => {
  it("has no dam to break — the blue band already rests on the floor", () => {
    expect(wallTop(0, STACKED)).toBeGreaterThan(STACKED.height);
  });

  it("still starts as its own rectangle and still ends full-bleed", () => {
    const f = createFluid(STACKED);
    stateAt(f, 0);
    for (let i = 0; i < f.n; i++) {
      expect(f.y[i]).toBeGreaterThan(STACKED.blockY - f.spacing);
    }
    stateAt(f, 1);
    const cover = coverage(f, 16, 30, f.spacing);
    expect([...cover].every((v) => v > 0)).toBe(true);
  });
});

describe("the palette comes from the token", () => {
  it("derives four distinct tones from one hex", () => {
    const p = derivePalette("#002FA7");
    expect(p.base).toBe("rgb(0,47,167)");
    expect(new Set([p.base, p.ink, p.mid, p.light]).size).toBe(4);
  });

  it("falls back rather than emitting a broken colour", () => {
    expect(derivePalette("  ").base).toBe("rgb(0,47,167)");
  });
});
