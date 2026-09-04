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
  GRID_FADE_SVH,
  REFRACT_ENERGY_MIN,
  REFRACT_FPS,
  REFRACT_NEUTRAL,
  REFRACT_SCALE_PX,
  REFRACT_TILE,
  buildGridFrag,
  buildSponge,
  deadTravelSvh,
  gridLineDistance,
  gridOpacity,
  wobbleAt,
  wobbleVelocityAt,
} from "../underwater-grid-math";
import { FLIP_SHARE } from "../checker-flip-grid";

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

  it("reads the real numbers (so none of this passes vacuously)", () => {
    expect(trackSvh).toBeGreaterThan(100);
    expect(overlapSvh).toBeGreaterThan(0);
    expect(FLIP_SHARE).toBeGreaterThan(0);
    expect(FLIP_SHARE).toBeLessThan(1);
  });

  it("leaves dead white travel for the fade to happen in, and the fade fits inside it", () => {
    // ⛔ THIS IS THE GUARD. If the cards' overlap is ever raised past the
    // checker's tail minus the fade, the grid finishes arriving AFTER the
    // wrapper's own top edge has entered the frame — which is the *"huge
    // white gap"* the owner reported, in reverse.
    expect(dead).toBeGreaterThan(0);
    expect(GRID_FADE_SVH).toBeLessThanOrEqual(dead);
  });

  it("is 0 while the checkerboard is still calming", () => {
    const vh = 900;
    // Wrapper top well below the fold: the flip has not finished.
    expect(gridOpacity(vh * 3, vh * 8, vh, dead)).toBe(0);
    // One svh before the flip ends, still nothing.
    const flipDone = vh + (dead / 100) * vh;
    expect(gridOpacity(flipDone + 0.01 * vh, vh * 6, vh, dead)).toBe(0);
    expect(gridOpacity(flipDone, vh * 6, vh, dead)).toBe(0);
  });

  it("reaches 1 while the frame under it is STILL the checker's frozen white", () => {
    const vh = 900;
    const flipDone = vh + (dead / 100) * vh;
    const full = flipDone - (GRID_FADE_SVH / 100) * vh;
    expect(gridOpacity(full, vh * 6, vh, dead)).toBeCloseTo(1, 6);
    // …and `full` is still at or below the fold, i.e. the wrapper's own top
    // edge has not entered the viewport yet. That is the whole deliverable:
    // the grid arrives ON the frozen frame, not by scrolling into it.
    expect(full).toBeGreaterThanOrEqual(vh);
  });

  it("rises monotonically, and is a pure function of the rect", () => {
    const vh = 900;
    let prev = -1;
    for (let top = vh * 2; top >= 0; top -= 4) {
      const v = gridOpacity(top, top + vh * 6, vh, dead);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
      // Called twice with the same input it must answer the same thing —
      // there is no time term, so the transition is reversible to the pixel.
      expect(gridOpacity(top, top + vh * 6, vh, dead)).toBe(v);
    }
    expect(prev).toBeCloseTo(1, 6);
  });

  it("takes itself off the screen before the next section arrives", () => {
    const vh = 900;
    // ⚠️ A FIXED CANVAS IS NOT CLIPPED BY ITS WRAPPER, and the pricing section
    // paints its ground in the block-background layer — under every positioned
    // element. Without this the grid would be drawn over pricing.
    expect(gridOpacity(-vh * 4, vh, vh, dead)).toBe(0);
    expect(gridOpacity(-vh * 4, vh + (GRID_FADE_SVH / 100) * vh, vh, dead)).toBeCloseTo(1, 6);
    expect(gridOpacity(-vh * 4, vh * 0.5, vh, dead)).toBe(0);
  });

  it("answers 0 rather than NaN before the viewport is measured", () => {
    expect(gridOpacity(0, 0, 0, dead)).toBe(0);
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
