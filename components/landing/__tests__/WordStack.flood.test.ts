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
import { floodEdgePath, floodEdgeLine, FLOOD_EDGE_AMP } from "../word-stack-motion";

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

  it("⛔ builds the front from ONE path, never from stacked boxes", () => {
    /*
     * Owner: *"the waves are being choppy"*.
     *
     * The choppiness was three SVG layers, each in its own finite box, each
     * translated vertically by its own drift — so a box EDGE landed inside the
     * viewport and the union's leading edge stepped ~58px sideways at that
     * line. Measured on the page: layer A's box ended at y=745 in a 900px
     * viewport.
     *
     * The layering survives as three SINE COMPONENTS with drifting phases
     * inside one full-height curve. A sum of sines has no box, so it has no
     * edge, so it cannot step — which is why this is asserted structurally
     * and not as a tolerance.
     */
    expect(code).not.toContain("FLOOD_WAVES");
    expect(code).not.toContain("floodWavePath");
    // The drift is a PHASE, not a per-layer transform.
    expect(code).toContain("const phase = useTransform(advance, floodEdgePhase)");
    expect(code).not.toMatch(/drift[A-C]/);
  });

  it("⛔ has no grey scrim on the white panel", () => {
    // The old feather was a `linear-gradient` band AHEAD of the front, and a
    // translucent blue over white composites to GREY — which the owner named.
    // It also had straight edges, announcing the front as a rectangle a moment
    // before the water arrived as a curve. The feather is a blurred copy of
    // the edge itself now: same shape, and blue rather than grey.
    expect(code).not.toContain("linear-gradient");
    expect(code).not.toContain("color-mix");
    expect(code).toContain('filter: "blur(');
  });
});

/** The leading edge's x samples, parsed back out of the generated path. */
const edgeSamples = (n: number): number[] =>
  floodEdgePath(0.3, n)
    .slice(1)
    .split(" L")
    .filter((seg: string) => !seg.startsWith("120,"))
    .map((seg: string) => Number(seg.split(",")[0]));

describe("the crest geometry", () => {
  it("the stroked edge is OPEN — never the closed body", () => {
    // ⛔ `floodWavePath` closes with `L120,H L120,0 Z`, the straight
    // right-hand side that turns the curve into a filled body. Stroking THAT
    // draws a bright vertical hairline down the middle of the water, where
    // the closure runs — a seam in the one element whose job is to have none.
    const fill = floodEdgePath(0.3);
    const edge = floodEdgeLine(0.3);
    expect(fill).toMatch(/ L120,1000 L120,0 Z$/);
    expect(edge).not.toContain("L120,");
    expect(edge.endsWith("Z")).toBe(false);
    expect(fill.startsWith(edge)).toBe(true);
  });

  it("tapers to the mid-line at both ends", () => {
    // A crest sliced off by the top of the viewport reads as a mistake, not
    // as water, so the amplitude has to reach zero at both ends.
    const xs = edgeSamples(160);
    const mid = 100 - FLOOD_EDGE_AMP;
    expect(Math.abs(xs[0] - mid)).toBeLessThan(0.5);
    expect(Math.abs(xs[xs.length - 1] - mid)).toBeLessThan(0.5);
  });

  it("⛔ HAS NO CORNER — and proves it by REFINING, not by a tolerance", () => {
    /*
     * ⚠️ THE OBVIOUS VERSION OF THIS TEST IS WRONG, and it was written twice
     * before this one. "Max second difference < k" is not a property of the
     * CURVE, it is a property of the curve AND the sample count: the same
     * smooth wave measured at 160 samples reports 0.27 and at 640 reports
     * 0.02. So the literal has to be re-tuned every time `samples` changes,
     * which means it stops meaning anything the first time somebody tunes it
     * to make the suite pass.
     *
     * The scale-free question is whether the SECOND DERIVATIVE converges.
     * Normalise by the step (multiply by N²) and refine 8x:
     *
     *   this curve            x1.19  (converging)
     *   the `t ** 0.45` taper x2.84  (diverging)
     *
     * ⚠️ 160 -> 320 AND NOT FURTHER, and that is not timidity. The path stores
     * two decimals, so at 1280 samples the true second difference (~0.005) is
     * BELOW the 0.01 quantum and the measurement becomes rounding noise — it
     * reports x4.7 for this perfectly smooth curve. The window has to stay
     * where the signal is well above the quantisation, and 160 -> 320 is: the
     * raw values there are 0.27 and 0.076.
     *
     * That second row is not hypothetical — it is the taper this wave shipped
     * with once. `t ** 0.45` has an INFINITE derivative at 0 and 1, so the
     * amplitude ramped vertically at both ends and put a genuine corner into a
     * curve whose whole purpose is that it has none. A divergent normalised
     * curvature IS a corner; a convergent one cannot be.
     */
    const norm = (n: number) => {
      const xs = edgeSamples(n);
      let worst = 0;
      for (let i = 2; i < xs.length; i++) {
        worst = Math.max(worst, Math.abs(xs[i] - 2 * xs[i - 1] + xs[i - 2]));
      }
      return worst * n * n;
    };
    const coarse = norm(160);
    const fine = norm(320);
    expect(coarse).toBeGreaterThan(0);
    expect(
      fine / coarse,
      "the edge's curvature grows under refinement — that is a corner, not a wave",
    ).toBeLessThan(2);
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
    // The panel's ground is a plain `background` in its style object — no
    // MotionValue anywhere near it.
    expect(code).toMatch(/className="relative z-20 flex w-full flex-1[^"]*"/);
    // The panel's own style object, `{ background: PANEL }`. (This used to
    // match the TRACK's `background: PANEL, height:` by accident; the track is
    // transparent now — owner, 2026-09-03, on the statement→stack seam: *"You
    // need to freeze the frame so it's seamless"* — so the match is the panel.)
    expect(code).toMatch(/style=\{\{\s*background: PANEL\s*\}\}/);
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
