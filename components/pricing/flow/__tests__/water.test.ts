/**
 * The water transition's pure half: which ground a step lands on, the ring's
 * geometry, and how long the run lasts — plus the two source-level pins that
 * keep the CSS and the canvas on the SAME clock and under the SAME ceiling.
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
  WATER_BEATS,
  WATER_DROP_PX,
  WATER_GROUNDS,
  WATER_GROUND_HOME,
  WATER_MAX_ALPHA,
  WATER_MAX_MS,
  WATER_RUN_UNITS,
  parseCssTimeMs,
  waterDropScale,
  waterDurationMs,
  waterEase,
  waterGroundFor,
  waterRadius,
} from "../water";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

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

describe("ONE ring, and it always covers the stage", () => {
  it("reaches the farthest corner from any origin, with a hair to spare", () => {
    const w = 1440;
    const h = 844;
    for (const [x, y] of [
      [0, 0],
      [w, h],
      [w * 0.5, h * 0.5],
      [w * 0.8, h * 0.9], // a Next button, bottom end
      [w * 0.2, h * 0.55], // a chip
    ]) {
      const r = waterRadius(x, y, w, h);
      for (const [cx, cy] of [
        [0, 0],
        [w, 0],
        [0, h],
        [w, h],
      ]) {
        expect(r, `origin ${x},${y} corner ${cx},${cy}`).toBeGreaterThan(
          Math.hypot(cx - x, cy - y),
        );
      }
    }
  });

  it("starts as a drop that is real pixels wide and never a zero-scaled layer", () => {
    const r = waterRadius(1100, 760, 1440, 844);
    const s = waterDropScale(r);
    expect(s * 2 * r).toBeCloseTo(WATER_DROP_PX, 5);
    expect(waterDropScale(0)).toBeGreaterThan(0);
    expect(waterDropScale(Number.POSITIVE_INFINITY)).toBeGreaterThan(0);
  });

  it("the water ease is quick to start and long to settle, and stays in range", () => {
    expect(waterEase(0)).toBe(0);
    expect(waterEase(1)).toBe(1);
    expect(waterEase(0.25)).toBeGreaterThan(0.6); // most of the way early
    expect(waterEase(0.5)).toBeGreaterThan(0.9); // then a long settle
    expect(waterEase(-1)).toBe(0);
    expect(waterEase(2)).toBe(1);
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
    // The whole move: the drop and the ring, back to back, under the cap.
    expect(ms).toBe(200 * WATER_RUN_UNITS);
    // A retimed token cannot push it past the cap.
    expect(waterDurationMs("5s")).toBe(WATER_MAX_MS);
  });

  it("zero stays zero: a reduced-motion token is an answer, not a failure", () => {
    expect(parseCssTimeMs("0ms")).toBe(0);
    expect(waterDurationMs("0ms")).toBe(0);
  });
});

describe("⛳ THE CSS PLAYS THE SAME BEATS, BY NAME", () => {
  /*
   * app/globals.css cannot import water.ts, so the two are pinned against each
   * other here: the ring's keyframes run `drop + ring` units, the drop lands
   * at `drop / (drop + ring)` of them, the outgoing screen dissolves over
   * `out`, and the incoming headline waits `in`. One clock, or the colour
   * front and the crests behind it drift apart.
   */
  const css = read("app/globals.css");
  const ring = css.slice(css.indexOf("[data-flow-ring] {"));

  it("the ring runs the whole move and lands the drop at the named beat", () => {
    expect(ring).toContain(
      `animation: flow-ring-in calc(var(--duration-state) * ${WATER_RUN_UNITS})`,
    );
    const impact = Math.round((WATER_BEATS.drop / WATER_RUN_UNITS) * 100);
    expect(css).toMatch(
      new RegExp(`@keyframes flow-ring-in \\{[\\s\\S]*?\\n\\s+${impact}% \\{`),
    );
    // The bar's clipped fill is on the SAME percentages, or it drifts.
    expect(css).toMatch(
      new RegExp(`@keyframes flow-bar-ring-in \\{[\\s\\S]*?\\n\\s+${impact}% \\{`),
    );
    expect(css).toContain(
      `animation: flow-bar-ring-in calc(var(--duration-state) * ${WATER_RUN_UNITS})`,
    );
  });

  it("the screens leave and arrive on the named beats", () => {
    // The outgoing screen holds under the falling drop and goes as the ring
    // passes — delayed by the fall on Next, from frame 0 on Back.
    expect(css).toMatch(
      new RegExp(
        `animation: flow-screen-out calc\\(var\\(--duration-state\\) \\* ${WATER_BEATS.out}\\) var\\(--flow-ease\\)\\s+calc\\(var\\(--duration-state\\) \\* ${WATER_BEATS.drop}\\) both`,
      ),
    );
    expect(css).toContain(
      '[data-flow-dir="back"] [data-flow-screen][data-active="leaving"]',
    );
    // ⛔ And it is gone before the incoming one starts: two half-visible
    // questions in one slot is the crossfade this replaces.
    expect(WATER_BEATS.drop + WATER_BEATS.out).toBeLessThanOrEqual(WATER_BEATS.in);
    const incoming = css.slice(
      css.indexOf('[data-flow-run] [data-flow-screen][data-active="true"] {'),
    );
    expect(incoming).toContain(`calc(var(--duration-state) * ${WATER_BEATS.in}) both`);
    expect(incoming).toContain(
      `animation-delay: calc(var(--duration-state) * ${WATER_BEATS.in + WATER_BEATS.stagger})`,
    );
    expect(incoming).toContain(
      `animation-delay: calc(var(--duration-state) * ${WATER_BEATS.in + 2 * WATER_BEATS.stagger})`,
    );
    // Back arrives sooner: no fall to wait through, and the drain is past the
    // question by the impact beat.
    expect(WATER_BEATS.inBack).toBeLessThan(WATER_BEATS.in);
    expect(WATER_BEATS.inBack).toBeGreaterThanOrEqual(WATER_BEATS.out);
    const back = css.slice(css.indexOf('[data-flow-run][data-flow-dir="back"] [data-flow-screen][data-active="true"],'));
    expect(back).toContain(`animation-delay: calc(var(--duration-state) * ${WATER_BEATS.inBack})`);
    expect(back).toContain(
      `animation-delay: calc(var(--duration-state) * ${WATER_BEATS.inBack + WATER_BEATS.stagger})`,
    );
  });

  it("the ring's rim is capped at the same ceiling as the canvas", () => {
    expect(ring).toMatch(
      new RegExp(`var\\(--flow-rim\\) ${Math.round(WATER_MAX_ALPHA * 100)}%`),
    );
  });
});

describe("⛔ the contrast ceiling is a ceiling, not a suggestion", () => {
  const source = read("components/pricing/flow/WaterTransition.tsx");

  it("is the measured number, and lowering it can only be safer", () => {
    // 0.13 is where the weakest rung (`--loud-muted` on Klein blue) sits at
    // 4.87:1 with a crest covering it outright. At 0.20 it is 4.20 and at 0.24
    // it is 3.86 — under the floor. See the constant's docblock for all twelve.
    expect(WATER_MAX_ALPHA).toBeLessThanOrEqual(0.13);
    expect(WATER_MAX_ALPHA).toBeGreaterThan(0);
  });

  it("every alpha in the canvas goes through the ceiling, none is a literal", () => {
    // The failure this pins: one crest tuned by hand to "look better" and
    // quietly painting the question at 0.42, which is 3.56:1 on Klein.
    const decls = source.match(/globalAlpha\s*=\s*[^;]+;/g) ?? [];
    expect(decls.length).toBeGreaterThan(1);
    for (const decl of decls) {
      expect(decl, decl).toMatch(/globalAlpha\s*=\s*(alpha\(|a;|1;)/);
    }
    // `ring()` takes an already-ceilinged alpha, so every call site must pass
    // one rather than a bare number.
    const calls = source.match(/\n\s*ring\(f,[^;]+\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call, call).toContain("alpha(");
    }
  });

  it("⛔ draws nothing at all on the reveal, where the money is", () => {
    expect(source).toContain("if (isReveal) return;");
  });

  it("reads the ring's own origin and radius rather than guessing a second one", () => {
    for (const name of ["--flow-ox", "--flow-oy", "--flow-r"]) {
      expect(source).toContain(`"${name}"`);
    }
  });
});
