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
  REFRACT_ENERGY_MIN,
  REFRACT_FPS,
  REFRACT_NEUTRAL,
  REFRACT_SCALE_PX,
  REFRACT_MIN_SCALE_PX,
  REFRACT_REF_WIDTH_PX,
  REFRACT_TILE,
  buildGridFrag,
  buildSponge,
  checkerLeadSvh,
  deadTravelSvh,
  gridLineDistance,
  gridOpacity,
  refractScalePx,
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
    const grid = read("components/landing/UnderwaterGrid.tsx");
    const armed = /Math\.ceil\(FADE_START_LEAD_SVH \/ 100\)/.test(grid);
    expect(armed).toBe(true);
    expect(grid).toContain("${armVh * 100}%");
  });
});

/**
 * ═══ DELIVERABLE THREE: THE CARDS ARE UNDER THE WATER ══════════════════════
 * Owner: *"the cards look like they're above the water when they should be
 * below the water, me moving the cursor over them should distort how they
 * look"*. The warp itself is a browser filter and is proved by capture; what
 * is pinned here is that the wiring exists and that it can switch OFF.
 */
describe("the refraction filter", () => {
  const src = readFileSync(
    path.join(process.cwd(), "components/landing/UnderwaterGrid.tsx"),
    "utf8",
  );
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const cards = readFileSync(
    path.join(process.cwd(), "components/landing/FeatureCards.tsx"),
    "utf8",
  );

  it("is a displacement map on R and G, at a scale a card can be seen to bend by", () => {
    expect(code).toContain("feDisplacementMap");
    expect(code).toContain('xChannelSelector="R"');
    expect(code).toContain('yChannelSelector="G"');
    expect(REFRACT_SCALE_PX).toBeGreaterThanOrEqual(10);
    expect(REFRACT_SCALE_PX).toBeLessThanOrEqual(14);
  });

  it("bends a phone's card by the same FRACTION as a desktop's, not the same px", () => {
    // ⛔ A FLAT 14px SHIPPED ONCE AND WAS FOUR TIMES TOO STRONG ON A PHONE.
    // `scale` is an absolute length in the filtered element's user space, so
    // 14px is 1.1% of the cards' grid at 1440 (1240px wide) and 4.2% of it at
    // 375 (335px). Measured on a 20-step synthetic drag at dpr 2: 7.96% of
    // pixels moved >8 grey levels at 1440 against 34.15% at 375, with the
    // card's own body copy sheared past reading at the narrow width.
    expect(refractScalePx(REFRACT_REF_WIDTH_PX)).toBeCloseTo(REFRACT_SCALE_PX, 6);
    // The same fraction of the element, until the floor.
    expect(refractScalePx(REFRACT_REF_WIDTH_PX / 2)).toBeCloseTo(REFRACT_SCALE_PX / 2, 6);
    // A phone's card grid: strictly gentler, and still visible.
    const phone = refractScalePx(335);
    expect(phone).toBeLessThan(REFRACT_SCALE_PX / 3);
    expect(phone).toBeGreaterThanOrEqual(REFRACT_MIN_SCALE_PX);
    // Never stronger than the value the desktop capture was signed off at,
    // however wide the element gets, and never a NaN before layout.
    expect(refractScalePx(4000)).toBe(REFRACT_SCALE_PX);
    expect(refractScalePx(0)).toBe(REFRACT_SCALE_PX);
    expect(refractScalePx(Number.NaN)).toBe(REFRACT_SCALE_PX);
    // Monotonic in width, so there is no width at which it jumps.
    for (let w = 60; w < 2000; w += 37) {
      expect(refractScalePx(w + 37)).toBeGreaterThanOrEqual(refractScalePx(w));
    }
  });

  it("writes that scale onto the live filter, not just into a constant", () => {
    // The JSX value is only the ceiling; the running value is set per refresh
    // from the filtered element's measured width.
    expect(code).toContain("refractScalePx(r.width)");
    expect(code).toContain('feDispRef.current?.setAttribute("scale"');
  });

  it("is fed by an feImage from a small tile at a capped rate", () => {
    expect(code).toContain("feImage");
    // ⚠️ THE TILE COVERS ONE VIEWPORT AND THE REST OF THE GRID IS FLOODED
    // NEUTRAL. Captured at 375x812, a tile stretched over the whole 13-
    // viewport-tall column came back melted rather than refracted.
    expect(code).toContain('primitiveUnits="userSpaceOnUse"');
    expect(code).toContain("feFlood");
    expect(REFRACT_NEUTRAL).toBe("rgb(128,128,128)");
    expect([64, 96]).toContain(REFRACT_TILE);
    expect(REFRACT_FPS).toBeLessThanOrEqual(15);
    expect(REFRACT_ENERGY_MIN).toBeGreaterThan(0);
  });

  it("comes off entirely when the water is still", () => {
    // The filter is a CSS rule gated on an attribute the loop only sets while
    // the field carries energy — never an inline style that is always on.
    expect(code).toContain("[data-underwater-grid][data-refract] [data-underwater-refract]");
    expect(code).toContain("energy > REFRACT_ENERGY_MIN");
    expect(code).toContain('host.removeAttribute("data-refract")');
  });

  it("is hung on the cards' GRID, never on the sticky stage", () => {
    // A filter creates a containing block for fixed descendants and a
    // stacking context; on the stage that is the pinned-entrance bug the
    // cards' own file documents twice.
    expect(cards).toContain('data-underwater-refract=""');
    expect(cards).not.toMatch(/ref=\{stageRef\}[\s\S]{0,200}data-underwater-refract/);
  });
});
