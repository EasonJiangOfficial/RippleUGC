/**
 * The water transition's pure half: which motion plays, which ground it lands
 * on, and how long it runs.
 *
 * ⚠️ THE DURATION TESTS ARE A REGRESSION GUARD, NOT A FORMALITY. The first
 * build read `--duration-state` with a bare `parseFloat`, Chromium serialises
 * that computed value as `.2s`, and the whole transition ran for 0.76ms — every
 * effect drew nothing anyone could see. It was caught by sampling the real
 * canvas on the real page, and this is what stops it coming back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import {
  WATER_EFFECTS,
  WATER_GROUNDS,
  WATER_GROUND_HOME,
  WATER_MAX_ALPHA,
  WATER_MAX_MS,
  parseCssTimeMs,
  waterDurationMs,
  waterEffectFor,
  waterGroundFor,
} from "../water";

describe("four motions, one per Next", () => {
  it("is four DIFFERENT water motions, not one at four speeds", () => {
    expect(new Set(WATER_EFFECTS).size).toBe(WATER_EFFECTS.length);
    expect(WATER_EFFECTS).toEqual(["droplets", "sweep", "ring", "calm"]);
  });

  it("cycles, and never repeats on two consecutive screens", () => {
    for (let step = 1; step < 24; step++) {
      expect(waterEffectFor(step)).not.toBe(waterEffectFor(step + 1));
    }
  });

  it("is keyed on the DESTINATION, so Back replays the screen's own motion", () => {
    // Forward to 5 then back to 4 must show what 4 always shows.
    expect(waterEffectFor(4)).toBe(waterEffectFor(4));
    expect(waterEffectFor(1)).toBe(WATER_EFFECTS[0]);
    // ⛔ Never NaN or undefined at or below the resting step.
    for (const step of [0, -1, -7]) {
      expect(WATER_EFFECTS).toContain(waterEffectFor(step));
    }
  });
});

describe("the ground cycles with the steps", () => {
  it("names all four question grounds explicitly", () => {
    const seen = new Set<unknown>();
    for (let step = 0; step < WATER_GROUNDS; step++) {
      seen.add(waterGroundFor(step, false));
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3]);
  });

  it("changes on EVERY advance, which is what the owner asked Next to do", () => {
    for (let step = 0; step < 24; step++) {
      expect(waterGroundFor(step, false)).not.toBe(
        waterGroundFor(step + 1, false),
      );
    }
  });

  it("⛔ hands the REVEAL back to the mount's own ground", () => {
    // Where the money is, and where the plan cards render. Klein blue on the
    // landing, the display plate's navy on /pricing/decide — one value that
    // declares nothing, so neither surface is forced onto the other's plate.
    expect(waterGroundFor(7, true)).toBe(WATER_GROUND_HOME);
    expect(waterGroundFor(0, true)).toBe(WATER_GROUND_HOME);
  });

  it("never returns a negative or out-of-range index", () => {
    for (const step of [-1, -4, 0, 3, 4, 99]) {
      const g = waterGroundFor(step, false) as number;
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThan(WATER_GROUNDS);
    }
  });
});

describe("the run length comes from --duration-state, in whatever unit it is served", () => {
  it("reads BOTH serialisations of the same token", () => {
    // Authored `200ms`; Chromium's computed value is `.2s`. Both are 200.
    expect(parseCssTimeMs("200ms")).toBe(200);
    expect(parseCssTimeMs(".2s")).toBe(200);
    expect(parseCssTimeMs("0.2s")).toBe(200);
    expect(parseCssTimeMs(" 200MS ")).toBe(200);
    expect(waterDurationMs("200ms")).toBe(waterDurationMs(".2s"));
  });

  it("⛔ a unitless or unreadable value is NOT a number of milliseconds", () => {
    // This is the exact bug: `parseFloat(".2s") === 0.2`. Anything without a
    // unit is unreadable, so the caller falls back rather than running for
    // fractions of a millisecond.
    for (const bad of ["", "0.2", "200", "auto", "abc", "s", "1x"]) {
      expect(parseCssTimeMs(bad), bad).toBeNull();
    }
    expect(waterDurationMs("0.2")).toBe(waterDurationMs("200ms"));
    expect(waterDurationMs("")).toBeGreaterThan(100);
  });

  it("is long enough to be seen and short enough never to be waited on", () => {
    const ms = waterDurationMs("200ms");
    expect(ms).toBeGreaterThan(300);
    expect(ms).toBeLessThanOrEqual(WATER_MAX_MS);
    // A retimed token cannot push it past the cap.
    expect(waterDurationMs("5s")).toBe(WATER_MAX_MS);
  });

  it("zero stays zero: a reduced-motion token is an answer, not a failure", () => {
    expect(parseCssTimeMs("0ms")).toBe(0);
    expect(waterDurationMs("0ms")).toBe(0);
  });
});

describe("⛔ the contrast ceiling is a ceiling, not a suggestion", () => {
  const source = readFileSync(
    join(process.cwd(), "components/pricing/flow/WaterTransition.tsx"),
    "utf8",
  );

  it("is the measured number, and lowering it can only be safer", () => {
    // 0.13 is where the weakest rung (`--loud-muted` on Klein blue) sits at
    // 4.87:1 with the wave covering it outright. At 0.20 it is 4.20 and at 0.24
    // it is 3.86 — under the floor. See the constant's docblock for all twelve.
    expect(WATER_MAX_ALPHA).toBeLessThanOrEqual(0.13);
    expect(WATER_MAX_ALPHA).toBeGreaterThan(0);
  });

  it("every alpha in the canvas goes through the ceiling, none is a literal", () => {
    // The failure this pins: one effect tuned by hand to "look better" and
    // quietly painting the question at 0.42, which is 3.56:1 on Klein.
    for (const decl of source.match(/globalAlpha\s*=\s*[^;]+;/g) ?? []) {
      expect(decl, decl).toMatch(/globalAlpha\s*=\s*(alpha\(|a;|1;)/);
    }
    // `ring()` takes an already-ceilinged alpha, so every call site must pass
    // one rather than a bare number.
    for (const call of source.match(/\n\s*ring\(f,[^;]+\);/g) ?? []) {
      expect(call, call).toContain("alpha(");
    }
  });

  it("⛔ draws nothing at all on the reveal, where the money is", () => {
    expect(source).toContain("if (isReveal) return;");
  });
});
