/**
 * THE FLOOD SLOT: WHICH RENDERER IS IN IT, AND WHAT MUST NOT MOVE UNDERNEATH.
 *
 * ⚠️ THIS FILE EXISTS BECAUSE THE SLOT HAD NO TEST AT ALL, AND WHAT THAT
 * PROVED IS THAT A RENDERER SWAP WAS UNPROVABLE IN EITHER DIRECTION. Three
 * different renderers have been mounted here, each replacing the last because
 * the owner rejected it, and not one of those swaps turned a single assertion
 * red — including the two that happened on the same day.
 *
 * The history, so it is not re-litigated a fourth time:
 *   1. THE SIDE WAVE (b021fda07 / 1de7e05c2) — a vertical liquid front
 *      advancing across the white panel from the right, three layered crest
 *      paths drifting past each other, a feather ahead and a stroked
 *      highlight on the leading edge. Transform only.
 *   2. A SINGLE LEVELLING BODY (8a7af4ee7) — one closed shape, `d` rebuilt
 *      every frame so it could flatten.
 *   3. A REAL 2D FLUID (`LiquidFlood`, 5c8f87e16) — a dam break with a solver.
 *
 * Owner on 2 and 3: *"this looks awful"*, then *"honestly revert back to the
 * side wave thing"*. So 1 is the CHOSEN renderer, restored deliberately — not
 * a placeholder anybody is free to replace to make a test pass.
 *
 * Source guards, not a render: `WordStack` is a `useScroll`-driven pinned
 * section over a 740svh track with a canvas child, and jsdom reports every
 * element as 0x0 — a mounted assertion here would be testing jsdom's layout
 * engine, not the page.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { floodWavePath, floodWaveEdge } from "../word-stack-motion";

const source = readFileSync(
  join(process.cwd(), "components/landing/WordStack.tsx"),
  "utf8",
);

/** Comments stripped — several of them QUOTE the shapes asserted against. */
const code = source
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^[ \t]*\/\/.*$/gm, "");

describe("the flood slot", () => {
  it("holds exactly ONE renderer, taking the contract's two props", () => {
    // Two renderers in the slot at once is the half-done swap that would put
    // one body of water on top of another.
    expect(
      code.match(/<(\w+) progress=\{flood\} geometry=\{geometry\} \/>/g),
    ).toHaveLength(1);
    expect(code).toContain(
      "<FloodLayer progress={flood} geometry={geometry} />",
    );
  });

  it("is the SIDE WAVE, and the two rejected renderers are not mounted", () => {
    // ⛔ Do not flip this to make a test pass. The renderer is the owner's
    // call and he has now made it three times.
    expect(code).not.toContain("LiquidFlood");
    // The levelling body's signature: a `d` rebuilt from a live surface.
    expect(code).not.toContain("waterPaths");
    expect(code).not.toContain("waterLevel");
    // The side wave's signature: a translated front, per breakpoint.
    expect(code).toContain("const bodyX = useTransform(advance");
    expect(code).toContain("const bodyY = useTransform(advance");
    expect(code).toContain("FLOOD_WAVES");
  });

  it("keeps the rejected renderer's files in the tree, just unmounted", () => {
    // A replacement is being built against the same slot, and deleting the
    // contract or the solver would take work nobody asked to remove.
    for (const f of ["flood-contract.ts", "LiquidFlood.tsx"]) {
      expect(() =>
        readFileSync(join(process.cwd(), "components/landing", f), "utf8"),
      ).not.toThrow();
    }
    expect(code).toContain('from "./flood-contract"');
  });

  it("draws three crest layers, and strokes only the leading one", () => {
    // ⛔ A crest line is a highlight on the SURFACE, and a surface has one
    // front. All three were stroked once, and the two inner strokes drew
    // hairlines INSIDE the body of the water.
    const waves = source.slice(source.indexOf("const FLOOD_WAVES"));
    expect(waves.match(/floodWavePath\(/g)).toHaveLength(3);
    expect(waves.match(/floodWaveEdge\(/g)).toHaveLength(1);
    expect(waves.match(/edge: null/g)).toHaveLength(2);
  });
});

describe("the crest geometry", () => {
  it("the stroked edge is OPEN — never the closed body", () => {
    // ⛔ `floodWavePath` closes with `L120,H L120,0 Z`, the straight
    // right-hand side that turns the curve into a filled body. Stroking THAT
    // draws a bright vertical hairline down the middle of the water, where
    // the closure runs — a seam in the one element whose job is to have none.
    const fill = floodWavePath(0, 34, 1.6);
    const edge = floodWaveEdge(0, 34, 1.6);
    expect(fill).toMatch(/ L120,1000 L120,0 Z$/);
    expect(edge).not.toContain("L120,");
    expect(edge.endsWith("Z")).toBe(false);
    expect(fill.startsWith(edge)).toBe(true);
  });

  it("tapers to the mid-line at both ends, with no corner", () => {
    // A crest cut off by the top of the viewport reads as a mistake, not as
    // water — and an amplitude ramp with an infinite derivative at the ends
    // puts a genuine corner in a curve whose whole purpose is not to have one.
    const xs = floodWavePath(0, 34, 1.6)
      .slice(1)
      .split(" L")
      .filter((s) => !s.startsWith("120,"))
      .map((s) => Number(s.split(",")[0]));
    const mid = 100 - 34;
    expect(Math.abs(xs[0] - mid)).toBeLessThan(0.5);
    expect(Math.abs(xs[xs.length - 1] - mid)).toBeLessThan(0.5);
    // ⚠️ THE KINK MEASURE IS THE SECOND DIFFERENCE, NOT THE FIRST. A smooth
    // wave of amplitude 34 sampled 240 times has a first difference of ~0.95
    // at its steepest — that is the wave, not a corner. Curvature is what
    // tells them apart, and it is what caught the real defect: the amplitude
    // taper was once `t ** 0.45`, whose derivative is INFINITE at both ends,
    // so the curve ramped vertically there and put a genuine corner in it.
    // Measured on the shipped path: 0.070. The ceiling is a regression bound
    // with room, not a fitted number.
    let curvature = 0;
    for (let i = 2; i < xs.length; i++) {
      curvature = Math.max(
        curvature,
        Math.abs(xs[i] - 2 * xs[i - 1] + xs[i - 2]),
      );
    }
    expect(curvature).toBeLessThan(0.2);
  });
});

describe("the blue panel stays solid until the front reaches it", () => {
  /**
   * ⚠️ A FADE WAS ADDED HERE FOR THE FLUID AND CAME OUT WITH IT. That sim's
   * first beat COLLAPSES the blue rectangle, so an opaque panel at `z-20`
   * over a flood at `z-10` hid the column it was collapsing (owner: *"how is
   * water frozen on the right"*).
   *
   * ⛔ IT MUST NOT COME BACK FOR THE SIDE WAVE. This renderer sweeps a front
   * ACROSS a panel it never paints, so fading the ground under it would open
   * a hole in the section — the page showing through the right half — for the
   * whole run-up before the front arrives.
   */
  it("has no opacity map on the panel's ground", () => {
    expect(code).not.toContain("panelGround");
    expect(code).toMatch(
      /className="relative z-20 flex w-full flex-1[^"]*"\s*\n\s*style=\{\{ background: PANEL \}\}/,
    );
  });

  it("the words still clear on their own, later timeline", () => {
    // Owner: *"the wave should start first and blue should cover the screen
    // before the text fades"*. `wordsClear` runs on the FLOOD's progress and
    // is independent of anything the panel does, so it survives a swap.
    expect(code).toContain("opacity: wordsClear");
    expect(code).toContain(
      "const wordsClear = useTransform(flood, wordsClearOpacity)",
    );
  });
});
