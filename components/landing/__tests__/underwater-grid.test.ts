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
  buildGridFrag,
  buildSponge,
  gridLineDistance,
  wobbleAt,
} from "../underwater-grid-math";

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

  it("drifts, slowly — the same point moves over a minute and barely over a second", () => {
    const at = (t: number) => wobbleAt(500, t);
    expect(Math.abs(at(30) - at(0))).toBeGreaterThan(1);
    expect(Math.abs(at(1) - at(0))).toBeLessThan(1);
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
