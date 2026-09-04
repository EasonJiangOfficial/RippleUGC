/**
 * THE FLOOD SLOT: WHAT `WordStack` MOUNTS IN IT, AND WHAT GETS OUT OF ITS WAY.
 *
 * ⚠️ THIS FILE EXISTS BECAUSE THE PLACEHOLDER HAD NO TEST AT ALL. `FloodLayer`
 * — the analytic SVG surface that used to fill this slot — was deleted on
 * 2026-09-03 when the real 2D fluid (`components/landing/LiquidFlood.tsx`)
 * landed, and NOTHING went red, because no assertion anywhere named it. So the
 * swap was unprovable in either direction: nothing showed the placeholder had
 * been there, and nothing shows the real renderer is there now. These are the
 * assertions that were missing, written against the new state rather than
 * removed along with the old one.
 *
 * Source guards, not a render: `WordStack` is a `useScroll`-driven pinned
 * section over a 500svh track with a canvas child, and jsdom reports every
 * element as 0x0 — a mounted assertion here would be testing jsdom's layout
 * engine, not the page. What these pin is STRUCTURAL and survives that: which
 * component owns the slot, and which layer carries the panel's ground.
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

describe("the flood slot holds the real fluid", () => {
  it("mounts LiquidFlood, and the analytic placeholder is gone for good", () => {
    expect(code).toContain(
      "<LiquidFlood progress={flood} geometry={geometry} />",
    );
    // ⛔ The placeholder may not come back under its own name OR as a second
    // renderer beside the real one. Owner, on what it produced: *"you did a
    // lazy job and didnt make the block actually look like it suddenly turned
    // into water"*.
    expect(code).not.toContain("FloodLayer");
  });

  it("talks to the renderer through the contract and nothing else", () => {
    // `flood-contract.ts` is the ONLY thing the two sides share: this file
    // owns the scroll, the panels and the stacking order; the flood owns the
    // water. A deep import either way is the coupling the contract prevents.
    expect(code).toContain('from "./LiquidFlood"');
    expect(code).not.toMatch(/from "\.\/LiquidFlood\/.+"/);
    expect(code).not.toMatch(/from "\.\/liquid-flood-(sim|paint)"/);
  });
});

describe("the blue panel's ground gets out of the water's way", () => {
  /**
   * Owner, on the old build: *"how is water frozen on the right"*.
   *
   * The sim's first beat is the blue rectangle LOSING ITS CORNERS and
   * slumping left. The panel was painting its own opaque blue at `z-20`, one
   * layer above the flood at `z-10`, so the column being collapsed stayed
   * hidden behind a rectangle that never moved. The right looked frozen
   * because it was a `background` declaration, not water.
   */
  it("the ground is its own layer, so it can leave without taking the words", () => {
    // If the ground goes back onto the container, the words go with it — and
    // the owner's other ruling is that they must NOT: *"the wave should start
    // first and blue should cover the screen before the text fades"*.
    expect(code).toMatch(
      /<motion\.div\s+aria-hidden="true"\s+className="absolute inset-0"\s+style=\{\{ background: PANEL, opacity: panelGround \}\}/,
    );
    // The words keep their own, later timeline.
    expect(code).toContain("opacity: wordsClear");
  });

  it("the ground clears before the sim's first drawn frame", () => {
    // `LiquidFlood` draws this exact rectangle itself while progress < 0.035
    // (flood-contract.ts: "pixel-identical to the plain 50/50 split at 0"),
    // which is what lets the hand-off be this abrupt without a visible seam.
    // A slower fade would show the page through the gap between the two.
    const match = code.match(
      /const panelGround = useTransform\(flood, \[0, ([\d.]+)\], \[1, 0\]\)/,
    );
    expect(match, "panelGround must map the flood, not latch on it").not.toBe(
      null,
    );
    expect(Number(match![1])).toBeLessThan(0.035);
  });

  it("is a MotionValue map, so scrolling back up restores the panel", () => {
    // ⛔ NOT `useState` + an effect. `progress` is reversible by contract; a
    // renderer or a panel that latches on the way down strands itself when the
    // visitor scrolls back up.
    expect(code).not.toMatch(/setPanel|panelHidden|useState<boolean>\(\s*\)/);
  });

  it("the words sit above their own background rather than behind it", () => {
    // The ground is absolutely positioned; a NON-positioned sibling paints
    // under it. Without `relative` on the list, the stack disappears behind
    // the very panel it is written on.
    expect(code).toMatch(
      /<motion\.ol\s+className="relative flex w-full flex-col-reverse text-end"/,
    );
  });
});
