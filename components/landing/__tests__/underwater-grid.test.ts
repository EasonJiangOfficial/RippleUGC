/**
 * The wiggly-grid math, and the one thing about it that is a CLAIM rather
 * than a taste call: that this section's water is the hero's water.
 *
 * The shader itself cannot be tested here (jsdom has no WebGL2), so the split
 * is deliberate: every number lives in `underwater-grid-math.ts`, the GLSL is
 * BUILT from those numbers, and this file tests the numbers plus the fact that
 * the built GLSL actually carries them.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  GRID_CELL_PX,
  HERO_CELL_PX,
  HERO_FINGER_CAP,
  HERO_FINGER_GAIN,
  HERO_FINGER_RADIUS,
  HERO_INTERIOR_DAMP,
  HERO_SPONGE_CELLS,
  HERO_SUBSTEPS,
  HERO_TAP_MAX,
  HERO_TAP_MIN,
  HERO_WAVE_PUSH,
  LINE_ALPHA,
  WOBBLE,
  WOBBLE_MAX_PX,
  WOBBLE_PEAK_PX_PER_FRAME,
  CHECKER_INK_GONE,
  CARD_EASE,
  CARD_MAX_PX,
  CARD_MAX_SCALE,
  CARD_MAX_TILT_DEG,
  CARD_PUSH_PX,
  CARD_SETTLE_PX,
  CARD_TILT_DEG_PER_UNIT,
  CAUSTIC_MAX_ALPHA,
  CAUSTIC_SLOPE_ALPHA,
  CAUSTIC_TROUGH_ALPHA,
  WATER_ENERGY_MIN,
  buildGridFrag,
  buildSponge,
  cardWaterTransform,
  checkerLeadSvh,
  deadTravelSvh,
  gridLineDistance,
  gridOpacity,
  wobbleAt,
  wobbleVelocityAt,
} from "../underwater-grid-math";
import { FLIP_SHARE, STILL_AT, stillWater } from "../checker-flip-grid";

describe("the wobble", () => {
  it("bends every line at rest — a straight grid is the thing being avoided", () => {
    // Owner: *"I want the lines to be wiggly"*. At t = 0, with no pointer and
    // no drift yet, the offset must already vary along the line.
    const samples = Array.from({ length: 400 }, (_, i) => wobbleAt(i * 4, 0));
    const spread = Math.max(...samples) - Math.min(...samples);
    expect(spread).toBeGreaterThan(6);
  });

  it("stays a GENTLE wobble — never wide enough for neighbouring lines to cross", () => {
    // If the excursion ever reached half a cell, two lines would touch and the
    // grid would stop reading as a grid.
    for (let v = -2000; v <= 2000; v += 7) {
      for (const t of [0, 3.3, 61, 900]) {
        expect(Math.abs(wobbleAt(v, t))).toBeLessThanOrEqual(WOBBLE_MAX_PX + 1e-9);
      }
    }
    expect(WOBBLE_MAX_PX).toBeLessThan(GRID_CELL_PX / 4);
  });

  /**
   * ⚠️ THIS ASSERTION WAS REVERSED BY AN OWNER RULING, NOT BY A REFACTOR.
   *
   * It used to read `expect(|at(1) - at(0)|).toBeLessThan(1)` — the wobble had
   * to move LESS than 1px in a second — and it defended that as "slow ambient
   * drift". Owner, 2026-09-04, on the landed first pass: *"also those wiggly
   * lines should move"*. At 0.72 px/s a 1px hairline on white cannot be seen
   * to move at all, so the old ceiling was pinning the defect.
   *
   * What is pinned now is the VELOCITY, in the unit the eye judges — px per
   * 60fps frame — with a floor as well as a ceiling. The floor is the owner's
   * report; the ceiling is that a grid sliding faster than ~0.5 px/frame stops
   * reading as a current and starts reading as a glitch.
   */
  it("moves at a speed a viewer can see, and no faster", () => {
    expect(WOBBLE_PEAK_PX_PER_FRAME).toBeGreaterThanOrEqual(0.2);
    expect(WOBBLE_PEAK_PX_PER_FRAME).toBeLessThanOrEqual(0.4);

    // And that peak is not a number nobody reaches: sample the real field and
    // check the TYPICAL speed is in the same band, not two orders below it.
    let sum = 0;
    let n = 0;
    for (let v = 0; v < 2000; v += 13) {
      for (let t = 0; t < 12; t += 0.37) {
        sum += Math.abs(wobbleVelocityAt(v, t));
        n++;
      }
    }
    const typical = sum / n / 60;
    expect(typical).toBeGreaterThan(0.1);
    expect(typical).toBeLessThan(WOBBLE_PEAK_PX_PER_FRAME);
  });

  it("still moves a real distance over a second, measured on wobbleAt itself", () => {
    // The velocity above is a derivative; this is the same claim measured the
    // way a screenshot diff measures it — two samples, one second apart.
    const at = (t: number) => wobbleAt(500, t);
    expect(Math.abs(at(1) - at(0))).toBeGreaterThan(1);
    // …and it is still a wobble, not a slide: it never leaves its amplitude.
    expect(Math.abs(at(1))).toBeLessThanOrEqual(WOBBLE_MAX_PX);
  });

  it("is the derivative of wobbleAt, so the two can never disagree", () => {
    const h = 1e-4;
    for (const [v, t] of [[0, 0], [317, 2.1], [-940, 8.6]] as const) {
      const numeric = (wobbleAt(v, t + h) - wobbleAt(v, t - h)) / (2 * h);
      expect(wobbleVelocityAt(v, t)).toBeCloseTo(numeric, 4);
    }
  });

  it("is two octaves, both with a real amplitude and a real period", () => {
    expect(WOBBLE).toHaveLength(2);
    for (const w of WOBBLE) {
      expect(w.amp).toBeGreaterThan(0);
      expect(w.freq).toBeGreaterThan(0);
      expect(w.speed).not.toBe(0);
    }
  });
});

describe("the gridline distance field", () => {
  it("is zero on a line and half a cell at the far side of one", () => {
    expect(gridLineDistance(0)).toBeCloseTo(0);
    expect(gridLineDistance(GRID_CELL_PX * 3)).toBeCloseTo(0);
    expect(gridLineDistance(GRID_CELL_PX / 2)).toBeCloseTo(GRID_CELL_PX / 2);
    expect(gridLineDistance(-GRID_CELL_PX * 2)).toBeCloseTo(0);
  });

  it("never leaves [0, cell/2], including well off the page", () => {
    for (let x = -5000; x <= 5000; x += 3.7) {
      const d = gridLineDistance(x);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(GRID_CELL_PX / 2 + 1e-9);
    }
  });
});

describe("the sponge", () => {
  it("damps below the interior everywhere on the border and reaches the interior inside", () => {
    const cols = 60;
    const rows = 40;
    const s = buildSponge(cols, rows);
    expect(s[0]).toBeLessThan(HERO_INTERIOR_DAMP);
    expect(s[Math.floor(rows / 2) * cols + Math.floor(cols / 2)]).toBeCloseTo(
      HERO_INTERIOR_DAMP,
      6,
    );
    // Monotone inward along the top edge, so there is no impedance step for a
    // wave to reflect off — the failure the hero's comment names.
    for (let x = 1; x < HERO_SPONGE_CELLS; x++) {
      expect(s[x * cols + x]).toBeGreaterThanOrEqual(s[(x - 1) * cols + (x - 1)]);
    }
    expect(s.every((v) => v > 0 && v <= HERO_INTERIOR_DAMP + 1e-9)).toBe(true);
  });
});

describe("the built shader carries the numbers", () => {
  const frag = buildGridFrag();

  it("is GLSL ES 3.00 with one output", () => {
    expect(frag.startsWith("#version 300 es")).toBe(true);
    expect(frag).toContain("out vec4 fragColor");
  });

  it("prints the grid cell, the line alpha and the hero's refraction gain", () => {
    expect(frag).toContain(`float cell = ${GRID_CELL_PX}.0;`);
    expect(frag).toContain(String(LINE_ALPHA));
    expect(frag).toContain(`grad * ${HERO_WAVE_PUSH}.0`);
  });

  it("emits every wobble octave, so the GLSL cannot drift from wobbleAt()", () => {
    for (const w of WOBBLE) {
      expect(frag).toContain(`sin(v * ${w.freq} + t * ${w.speed}`);
    }
  });

  it("never shadows a GLSL builtin with a variable", () => {
    // `float dot = ...` compiles on some drivers and not others; the crossing
    // mark is deliberately named `pip`.
    expect(frag).not.toMatch(/\bfloat\s+(dot|length|mix|step|cross)\b/);
  });
});

/**
 * ⚠️ THE POINT OF THIS BLOCK.
 *
 * Owner: *"make sure that for this white section I can just drag my cursor
 * around and it looks like I'm making a ripple through water, exactly like the
 * hero section."* The hero declares its constants `const` at module scope and
 * exports none of them, and `WaterRiverCanvas.tsx` is not this unit's file, so
 * they are MIRRORED in `underwater-grid-math.ts`. A mirror nobody checks is a
 * mirror that goes stale silently — and "silently feels different from the
 * hero" is precisely the defect the owner would report and nobody could find.
 * So: read the hero's source and assert each number is still what was copied.
 */
describe("the hero's constants, mirrored", () => {
  const hero = readFileSync(
    path.join(process.cwd(), "components/landing/WaterRiverCanvas.tsx"),
    "utf8",
  );

  const expectHeroConst = (name: string, value: number) => {
    const m = new RegExp(`const\\s+${name}\\s*=\\s*(-?[\\d.]+)\\s*;`).exec(hero);
    expect(m, `${name} is no longer declared in WaterRiverCanvas.tsx`).toBeTruthy();
    expect(Number(m![1]), `${name} drifted from the hero`).toBe(value);
  };

  it("reads the hero file at all (so this never passes vacuously)", () => {
    expect(hero.length).toBeGreaterThan(5000);
    expect(hero).toContain("stepWaveField");
  });

  it("matches the hero on every number that decides how the water feels", () => {
    expectHeroConst("CELL_PX", HERO_CELL_PX);
    expectHeroConst("SUBSTEPS", HERO_SUBSTEPS);
    expectHeroConst("INTERIOR_DAMP", HERO_INTERIOR_DAMP);
    expectHeroConst("SPONGE_CELLS", HERO_SPONGE_CELLS);
    expectHeroConst("WAVE_PUSH", HERO_WAVE_PUSH);
    expectHeroConst("FINGER_GAIN", HERO_FINGER_GAIN);
    expectHeroConst("FINGER_CAP", HERO_FINGER_CAP);
    expectHeroConst("FINGER_RADIUS", HERO_FINGER_RADIUS);
    expectHeroConst("TAP_MIN", HERO_TAP_MIN);
    expectHeroConst("TAP_MAX", HERO_TAP_MAX);
  });
});

/**
 * The wrapper's two hard constraints, read off its own source: it must own the
 * white ground (or the canvas is invisible behind two opaque sections), and it
 * must never create a scroll container or a stacking context (or the feature
 * cards' sticky stage dies — the exact failure FeatureCards.tsx documents).
 */
describe("the wrapper", () => {
  const src = readFileSync(
    path.join(process.cwd(), "components/landing/UnderwaterGrid.tsx"),
    "utf8",
  );
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("owns the white ground and hands transparency to its section children", () => {
    expect(code).toContain('const PAPER = "#FFFFFF"');
    expect(code).toContain("[data-underwater-grid] > section { background: transparent !important; }");
  });

  it("sets no overflow, no isolate and no transform", () => {
    expect(code).not.toMatch(/overflow/);
    expect(code).not.toMatch(/\bisolate\b/);
    expect(code).not.toMatch(/transform:/);
  });

  it("lets the pointer through to the cards", () => {
    expect(code).toContain("pointer-events-none");
  });
});

/**
 * ═══ DELIVERABLE ONE: THE HAND-OFF IS A FROZEN FRAME ═══════════════════════
 *
 * Owner, twice, on the first pass: *"after the transition to the features
 * section clears that's when the wiggly lines should show, right now there's a
 * huge white gap"*, then, on a capture of the canvas's top edge riding up
 * through a blank white viewport, *"there's still this transition problem,
 * freeze the frame or something"*.
 *
 * The picture cannot be tested here. The two things that DECIDE it can:
 * the arithmetic that says when the fade runs, and the fact that the wrapper
 * reads that arithmetic from the same two numbers the sections themselves use
 * instead of retyping them.
 */
describe("the hand-off", () => {
  const read = (file: string) =>
    readFileSync(path.join(process.cwd(), file), "utf8");

  /** The three numbers the fade is derived from, read from the files that own
   *  them so this can never pass against a stale copy. */
  const trackSvh = Number(
    /const\s+TRACK_HEIGHT\s*=\s*"(\d+(?:\.\d+)?)svh"/.exec(
      read("components/landing/CheckerFlip.tsx"),
    )![1],
  );
  const overlapSvh = Number(
    /export const SECTION_OVERLAP_SVH\s*=\s*(\d+(?:\.\d+)?)\s*;/.exec(
      read("components/landing/FeatureCards.tsx"),
    )![1],
  );
  const tailSvh = (1 - FLIP_SHARE) * (trackSvh - 100);
  const dead = deadTravelSvh(tailSvh, overlapSvh);

  /** The two anchors the fade actually runs between, as leads on the wrapper's
   *  top edge: bigger = earlier in the scroll. */
  const startLead = dead + checkerLeadSvh(STILL_AT, FLIP_SHARE, tailSvh);
  const fullLead = dead + checkerLeadSvh(CHECKER_INK_GONE, FLIP_SHARE, tailSvh);
  const op = (top: number, bottom: number, vh: number) =>
    gridOpacity(top, bottom, vh, startLead, fullLead);
  /** Wrapper top for a given lead, at viewport height `vh`. */
  const topAt = (lead: number, vh: number) => vh + (lead / 100) * vh;

  it("reads the real numbers (so none of this passes vacuously)", () => {
    expect(trackSvh).toBeGreaterThan(100);
    expect(overlapSvh).toBeGreaterThan(0);
    expect(FLIP_SHARE).toBeGreaterThan(0);
    expect(FLIP_SHARE).toBeLessThan(1);
  });

  it("finds the checker's last ink where stillWater actually loses it", () => {
    // ⛔ THE FIX FOR THE 160px BLANK WINDOW, AND IT IS THE ONLY THING THAT
    // MAKES THE REST OF THIS BLOCK TRUE. Measured at 1440x900, the middle
    // seven of nine horizontal bands read 0% ink from flip-end -120 through
    // flip-end +20 — nav on empty white — because the fade was anchored to
    // the end of the flip TRACK while the picture had cleared ~112px earlier.
    expect(CHECKER_INK_GONE).toBeGreaterThan(STILL_AT);
    expect(CHECKER_INK_GONE).toBeLessThan(1);
    // Ink either side of the boundary, asked of the checkerboard's own
    // function rather than asserted against a retyped 0.97.
    const ink = (p: number) => {
      const { width, alpha } = stillWater(p);
      return Math.max(0, width) * Math.max(0, alpha);
    };
    expect(ink(CHECKER_INK_GONE - 1e-6)).toBeGreaterThan(0);
    expect(ink(CHECKER_INK_GONE + 1e-6)).toBe(0);
  });

  it("is fully in BEFORE the checkerboard's last ink leaves the frame", () => {
    // ⛔ THIS IS THE DELIVERABLE. There must be no scroll position at which
    // the viewport carries neither the checker's water nor the grid — that
    // blank frame is the owner's *"huge white gap"*.
    expect(fullLead).toBeGreaterThan(dead);
    expect(startLead).toBeGreaterThan(fullLead);
    const vh = 900;
    // At the instant the ink goes, the grid is essentially all the way in.
    expect(op(topAt(fullLead, vh), vh * 6, vh)).toBeCloseTo(1, 6);
    // And it was already most of the way there a good beat before that.
    const half = (startLead + fullLead) / 2;
    expect(op(topAt(half, vh), vh * 6, vh)).toBeCloseTo(0.5, 6);
  });

  it("leaves dead white travel for the fade to happen in, and the fade fits inside it", () => {
    // ⛔ THIS IS THE GUARD. If the cards' overlap is ever raised past the
    // checker's tail, the grid finishes arriving AFTER the wrapper's own top
    // edge has entered the frame — the *"huge white gap"* in reverse.
    expect(dead).toBeGreaterThan(0);
    expect(fullLead).toBeGreaterThan(0);
  });

  it("is 0 while the checkerboard's water is still full strength", () => {
    const vh = 900;
    // Wrapper top well below the fold: the field has not even gone flat.
    expect(op(vh * 8, vh * 14, vh)).toBe(0);
    expect(op(topAt(startLead + 0.01, vh), vh * 10, vh)).toBe(0);
    expect(op(topAt(startLead, vh), vh * 10, vh)).toBe(0);
  });

  it("reaches 1 while the frame under it is STILL the checker's own frame", () => {
    const vh = 900;
    const full = topAt(fullLead, vh);
    expect(op(full, vh * 6, vh)).toBeCloseTo(1, 6);
    // …and `full` is still at or below the fold, i.e. the wrapper's own top
    // edge has not entered the viewport yet. That is the whole deliverable:
    // the grid arrives ON the frozen frame, not by scrolling into it.
    expect(full).toBeGreaterThanOrEqual(vh);
  });

  it("rises monotonically, and is a pure function of the rect", () => {
    const vh = 900;
    let prev = -1;
    for (let top = topAt(startLead + 10, vh); top >= 0; top -= 4) {
      const v = op(top, top + vh * 8, vh);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
      // Called twice with the same input it must answer the same thing —
      // there is no time term, so the transition is reversible to the pixel.
      expect(op(top, top + vh * 8, vh)).toBe(v);
    }
    expect(prev).toBeCloseTo(1, 6);
  });

  it("takes itself off the screen before the next section arrives", () => {
    const vh = 900;
    // ⚠️ A FIXED CANVAS IS NOT CLIPPED BY ITS WRAPPER, and the pricing section
    // paints its ground in the block-background layer — under every positioned
    // element. Without this the grid would be drawn over pricing.
    const span = startLead - fullLead;
    expect(op(-vh * 4, vh, vh)).toBe(0);
    expect(op(-vh * 4, vh + (span / 100) * vh, vh)).toBeCloseTo(1, 6);
    expect(op(-vh * 4, vh * 0.5, vh)).toBe(0);
  });

  it("answers 0 rather than NaN before the viewport is measured", () => {
    expect(op(0, 0, 0)).toBe(0);
    // A degenerate span (the two anchors collapsed) is 0, never a divide.
    expect(gridOpacity(900, 9000, 900, 20, 20)).toBe(0);
  });

  it("the wrapper arms its observer early enough to cover the head start", () => {
    // ⚠️ THE FADE NOW STARTS ~59svh BELOW THE FOLD. The IntersectionObserver
    // that arms the render loop used a flat 100% bottom margin, which was
    // sized for the old 17.7svh head start; short and the first frames of the
    // rise simply do not run.
    //
    // ⬅️ THE LOCAL `armVh` THIS USED TO SPELL OUT IS NOW THE MODULE CONSTANT
    // `ARM_VIEWPORTS`, because the same head start arms a second thing: the
    // whole GL build is deferred to `useNearViewport(hostRef, ARM_VIEWPORTS)`
    // rather than running on mount. One constant, so the loop can never arm
    // later than the context it draws with. See `underwater-grid-defer.test.tsx`.
    const grid = read("components/landing/UnderwaterGrid.tsx");
    const armed = /ARM_VIEWPORTS = Math\.max\(1, Math\.ceil\(FADE_START_LEAD_SVH \/ 100\)\)/.test(grid);
    expect(armed).toBe(true);
    expect(grid).toContain("${ARM_VIEWPORTS * 100}%");
    expect(grid).toContain("useNearViewport(hostRef, ARM_VIEWPORTS)");
  });
});

/**
 * ═══ DELIVERABLE THREE: THE CARDS ARE UNDER THE WATER ══════════════════════
 * Owner: *"the cards look like they're above the water when they should be
 * below the water, me moving the cursor over them should distort how they
 * look"*. That ruling is unchanged. What changed is the MECHANISM, because
 * the first one was the lag: *"why is the water drag effect on this section
 * so laggy"*.
 *
 * ⛔ THESE ASSERTIONS USED TO PIN AN SVG `feDisplacementMap`: its scale, its
 * per-width fraction, its 96x96 tile, its 15fps refresh and its `feFlood`
 * neutral. Every one of them described a filter that measured 292ms per frame
 * against the hero's 125ms in the same harness, and that filter is gone. The
 * assertions below pin the transform that replaced it, and pin the filter's
 * ABSENCE so it cannot come back by hand.
 */
describe("the cards, moved by the water", () => {
  const src = readFileSync(
    path.join(process.cwd(), "components/landing/UnderwaterGrid.tsx"),
    "utf8",
  );
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const cards = readFileSync(
    path.join(process.cwd(), "components/landing/FeatureCards.tsx"),
    "utf8",
  );
  const cardCode = cards.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("shoves a card by the SAME push the ruling under it gets", () => {
    // The card and the grid it lies on read one field; if they disagreed the
    // card would slide across its own reflection.
    expect(CARD_PUSH_PX).toBe(HERO_WAVE_PUSH);
    const t = cardWaterTransform(0.05, -0.03, 0.2);
    expect(t.x).toBeCloseTo(0.05 * HERO_WAVE_PUSH, 6);
    expect(t.y).toBeCloseTo(-0.03 * HERO_WAVE_PUSH, 6);
  });

  it("is identity in still water, so a page nobody touched carries nothing", () => {
    const t = cardWaterTransform(0, 0, 0);
    expect(t).toEqual({ x: 0, y: 0, rot: 0, scale: 1 });
  });

  it("stays a lens and never a lurch, however hard the field is driven", () => {
    // Owner's ceiling on the rotate: *"a small rotate (a degree or two max)"*.
    for (const sign of [1, -1]) {
      const t = cardWaterTransform(sign * 99, sign * 99, sign * 99);
      expect(Math.abs(t.x)).toBe(CARD_MAX_PX);
      expect(Math.abs(t.y)).toBe(CARD_MAX_PX);
      expect(Math.abs(t.rot)).toBe(CARD_MAX_TILT_DEG);
      expect(Math.abs(t.scale - 1)).toBeCloseTo(CARD_MAX_SCALE, 12);
    }
    expect(CARD_MAX_TILT_DEG).toBeLessThanOrEqual(2);
    expect(CARD_MAX_SCALE).toBeLessThanOrEqual(0.02);
    expect(CARD_MAX_PX).toBeLessThanOrEqual(16);
  });

  it("moves monotonically with the field, so there is no value it jumps at", () => {
    let last = -Infinity;
    for (let g = -0.5; g <= 0.5; g += 0.01) {
      const x = cardWaterTransform(g, 0, 0).x;
      expect(x).toBeGreaterThanOrEqual(last - 1e-9);
      last = x;
    }
  });

  it("tilts with the SLOPE under it, which is never zero while the water moves", () => {
    // ⛔ THE TILT USED TO BE THE GRADIENT DIFFERENCE BETWEEN THE CARD'S TWO
    // QUARTER POINTS AND THAT TERM WAS DEAD. A wake's impulse radius is about
    // 19px, so a quarter of a 400px card away the field is already zero and
    // the difference was the difference of two zeros: captured as
    // matrix(..., 5.34e-05, -5.34e-05, ...), three thousandths of a degree.
    expect(cardWaterTransform(0.1, 0, 0).rot).toBeCloseTo(0.1 * CARD_TILT_DEG_PER_UNIT, 6);
    expect(cardWaterTransform(-0.1, 0, 0).rot).toBeCloseTo(-0.1 * CARD_TILT_DEG_PER_UNIT, 6);
    // A shove and a tilt always come together: the card leans into the water
    // that is pushing it.
    const t = cardWaterTransform(0.15, 0, 0);
    expect(Math.sign(t.rot)).toBe(Math.sign(t.x));
  });

  it("samples where the POINTER is, not at the card's centre", () => {
    // ⛔ THE CENTRE SHIPPED FOR ONE CAPTURE AND WAS INVISIBLE. A 400x500 card
    // asked about its own middle reads water 200px from where the cursor made
    // any: captured as matrix(0.9993, ..., 0.13, 0.17), a thirteen-
    // hundredths-of-a-pixel shove. With the pointer clamped into the card's
    // box the same drag measures translate(11.73, -5.59), scale 1.0199,
    // rotate 1.59deg.
    const src2 = readFileSync(
      path.join(process.cwd(), "components/landing/UnderwaterGrid.tsx"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src2).toContain("const pt = lastPointer.current;");
    expect(src2).toContain("clamp(pt.x, r.left + 8, r.right - 8)");
    expect(src2).toContain("clamp(pt.y, r.top + 8, r.bottom - 8)");
  });

  it("eases, rather than snapping to the field every frame", () => {
    // A 240Hz mouse writing the raw sample would make the cards buzz.
    expect(CARD_EASE).toBeGreaterThan(0);
    expect(CARD_EASE).toBeLessThan(0.5);
    expect(CARD_SETTLE_PX).toBeGreaterThan(0);
    expect(CARD_SETTLE_PX).toBeLessThan(0.5);
  });

  it("writes a compositor transform on the PLATE, every frame, and removes it", () => {
    expect(code).toContain("cardWaterTransform(");
    expect(code).toContain('host.querySelectorAll<HTMLElement>("[data-underwater-card]")');
    expect(code).toContain("translate3d(");
    // Removed, not set to "none": an element with a transform of none still
    // carries the promoted layer the still page must not pay for.
    expect(code).toContain('c.el.style.transform = ""');
    expect(code).toContain("energy > WATER_ENERGY_MIN");
    expect(WATER_ENERGY_MIN).toBeGreaterThan(0);
  });

  it("reads every rect before it writes any transform", () => {
    // ⚠️ INTERLEAVING THE TWO IS SIX FORCED LAYOUTS A FRAME INSTEAD OF ONE,
    // which would hand back the cost this whole change removes.
    const read = code.indexOf("getBoundingClientRect()", code.indexOf("moveCards"));
    const write = code.indexOf("style.transform = `translate3d", code.indexOf("moveCards"));
    expect(read).toBeGreaterThan(0);
    expect(write).toBeGreaterThan(read);
  });

  it("has no SVG filter left anywhere, because the lag was the filter", () => {
    expect(code).not.toContain("feDisplacementMap");
    expect(code).not.toContain("feImage");
    expect(code).not.toContain("feFlood");
    expect(code).not.toContain("toDataURL");
    expect(code).not.toContain("filter: url(");
    expect(cardCode).not.toContain("data-underwater-refract");
  });

  it("is hung on the plate, never on the sticky stage or the section", () => {
    // A transform, like the filter it replaced, creates a containing block
    // for fixed descendants and a stacking context; on the stage that is the
    // pinned-entrance bug the cards' own file documents twice.
    expect(cardCode).toContain('data-underwater-card=""');
    expect(cardCode).not.toMatch(/ref=\{stageRef\}[\s\S]{0,200}data-underwater-card/);
    expect(cardCode).not.toMatch(/<section[\s\S]{0,300}data-underwater-card/);
    // It is on the plate, not on the motion cell Framer Motion already owns.
    expect(cardCode).not.toMatch(/<motion\.li[\s\S]{0,200}data-underwater-card/);
  });

  it("takes the glass off only while the water is moving", () => {
    // Measured, not assumed: six backdrop blurs over a canvas that repaints
    // every frame were 158.3ms p50 against 125.1ms with them off, alternated
    // six times in one session at 1440x900 dpr 2.
    expect(code).toContain("[data-underwater-grid][data-wet] [data-underwater-card]");
    expect(code).toContain("backdrop-filter: none !important");
    expect(code).toContain('host.setAttribute("data-wet", "")');
    expect(code).toContain('host.removeAttribute("data-wet")');
  });
});

/**
 * ═══ THE CAUSTIC IS A SHADER TERM, NOT A SECOND CANVAS ═════════════════════
 * It was a `position: fixed` full-viewport 2D canvas painted with
 * `putImageData` at the sim's lattice size and stretched by CSS. With the
 * card filter already gone, hiding that one element took a drag from 166.6ms
 * to 92.5ms per frame at 1440x900 dpr 2. The same three constants now run in
 * the fragment pass that was already sampling the same field.
 */
describe("the ripple shadow", () => {
  const frag = buildGridFrag();
  const src = readFileSync(
    path.join(process.cwd(), "components/landing/UnderwaterGrid.tsx"),
    "utf8",
  );

  it("carries the trough, the flank and the ceiling into the GLSL", () => {
    expect(frag).toContain(String(CAUSTIC_TROUGH_ALPHA));
    expect(frag).toContain(String(CAUSTIC_SLOPE_ALPHA));
    expect(frag).toContain(String(CAUSTIC_MAX_ALPHA));
    expect(frag).toContain("float wash");
    // Composited OVER the ruling, so a line inside a trough is the sum of
    // both and never the darker of the two.
    expect(frag).toContain("a = a + wash * (1.0 - a)");
  });

  it("is drawn by the grid pass, so the wrapper holds exactly one canvas", () => {
    expect(src.match(/<canvas/g) ?? []).toHaveLength(1);
    expect(src).not.toContain("putImageData");
    expect(src).not.toContain('getContext("2d"');
  });

  it("still goes flat under reduced motion", () => {
    // `grad` and `h` both carry uMotion, so a reduced-motion visitor gets a
    // still ground rather than a wash frozen mid-ripple.
    expect(frag).toContain("float h  = texture(uHeight, huv).r * uMotion;");
    expect(frag).toContain("* 0.5 * uMotion;");
  });
});

/**
 * ═══ THE CONTEXT SURVIVES A REMOUNT ════════════════════════════════════════
 * The teardown used to call `loseContext()` unconditionally, so StrictMode's
 * double effect, and every hot reload, handed the second run a context that
 * was dead before its first draw and the section went silently white. Same
 * guard, same shape, as `HallOfFameField.tsx`.
 */
describe("the WebGL context", () => {
  const src = readFileSync(
    path.join(process.cwd(), "components/landing/UnderwaterGrid.tsx"),
    "utf8",
  );
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("asks for a restore instead of drawing into a context born lost", () => {
    expect(code).toContain("gl.isContextLost()");
    expect(code).toContain("ext?.restoreContext()");
    expect(code).toContain('canvas.addEventListener("webglcontextrestored", onRestored, { once: true })');
  });

  it("never kills the context it is about to be handed back", () => {
    expect(code).not.toContain("loseContext()");
    // The GPU objects still go, but only while the context can free them.
    expect(code).toContain("if (!gl.isContextLost()) {");
  });
});
