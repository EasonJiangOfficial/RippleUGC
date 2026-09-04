/**
 * THE FLOOD SLOT: WHAT `WordStack` MOUNTS IN IT, AND WHAT MUST NOT MOVE
 * UNDERNEATH IT.
 *
 * ⚠️ THIS FILE EXISTS BECAUSE THE SLOT HAD NO TEST AT ALL, AND THE FIRST THING
 * THAT PROVED IS THAT A RENDERER SWAP WAS UNPROVABLE. `LiquidFlood` — a real
 * 2D fluid — was mounted here on 2026-09-03 and NOTHING went red, in either
 * direction: nothing showed the placeholder had been there, and nothing showed
 * the new renderer had arrived. The owner then looked at the fluid on the real
 * page and ruled: *"this looks awful"*, so it came straight back out. Two
 * silent swaps in one day is the argument for this file.
 *
 * ⛔ THE SLOT IS DELIBERATELY STILL ON THE PLACEHOLDER, AND THAT IS A HOLD,
 * NOT A DECISION. `FloodLayer` is an analytic one-body wave — a tilt, a level
 * and three sines — and the owner has already said what is wrong with it:
 * *"you did a lazy job and didnt make the block actually look like it suddenly
 * turned into water"*. It is the least-bad state while a replacement renderer
 * is built against the SAME `FloodRendererProps` contract. So these assertions
 * pin the CONTRACT and the hand-off, which the next renderer must also
 * satisfy — not the placeholder's own drawing, which is expected to go.
 *
 * Source guards, not a render: `WordStack` is a `useScroll`-driven pinned
 * section over a 500svh track with a canvas child, and jsdom reports every
 * element as 0x0 — a mounted assertion here would be testing jsdom's layout
 * engine, not the page.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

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
    // Whichever component is in the slot, this is the shape of the hand-off.
    // Two renderers in the slot at once is the half-done swap that would put
    // one body of water on top of another.
    const mounts = code.match(
      /<(\w+) progress=\{flood\} geometry=\{geometry\} \/>/g,
    );
    expect(mounts).toHaveLength(1);
  });

  it("is on the placeholder, and that is a HOLD with a reason on record", () => {
    // ⛔ Do not flip this to a new renderer to make a test pass. The swap is
    // the owner's call — the last one was reverted the same day (*"this looks
    // awful"*) — and when it happens this assertion changes WITH the import,
    // deliberately, so the swap can never again be silent.
    expect(code).toContain("<FloodLayer progress={flood} geometry={geometry} />");
    expect(code).not.toContain("LiquidFlood");
  });

  it("the renderer is reached through the contract and nothing else", () => {
    // `flood-contract.ts` is the ONLY thing the two sides share: this file
    // owns the scroll, the panels and the stacking order; the flood owns the
    // water. A deep import either way is the coupling the contract prevents.
    expect(code).toContain('from "./flood-contract"');
    expect(code).not.toMatch(/from "\.\/liquid-flood-(sim|paint)"/);
  });
});

describe("the blue panel stays solid until the water reaches it", () => {
  /**
   * ⚠️ THE PANEL'S GROUND IS A PLAIN `background`, AND FOR THIS RENDERER IT
   * MUST STAY ONE.
   *
   * A fade was added here on 2026-09-03 for the fluid, which needed the panel
   * out of the way: that sim's first beat COLLAPSES the blue rectangle, and an
   * opaque panel at `z-20` over a flood at `z-10` hid the column it was
   * collapsing (owner: *"how is water frozen on the right"*). It came out with
   * the sim.
   *
   * ⛔ IT MUST NOT COME BACK UNTIL A RENDERER THAT DRAWS THE PANEL ITSELF IS
   * IN THE SLOT. `FloodLayer` does NOT: it draws a wave sweeping ACROSS the
   * panel and never paints the panel's own rectangle. Fading the ground under
   * it would open a hole in the section — the page showing through the right
   * half — for the whole run-up before the wave arrives.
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
    // is independent of anything the panel does, so this survives every
    // renderer swap.
    expect(code).toContain("opacity: wordsClear");
    expect(code).toContain("const wordsClear = useTransform(flood, wordsClearOpacity)");
  });
});
