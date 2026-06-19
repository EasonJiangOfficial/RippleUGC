/**
 * Component contract test for portfolio-scaffold/src/components/ExampleUGC.astro.
 *
 * History (the recipes this file's NEGATIVE assertions still guard against):
 *
 *   1. An `items.length >= 4` branch once flipped between a CAPPED grid
 *      (`minmax(min(100%, 240px), 320px)`) and a STRETCH grid
 *      (`minmax(min(100%, 240px), 1fr)`). The `1fr` upper bound blew each
 *      tile up to viewport width on a 375px iPhone-SE viewport.
 *   2. An "always-capped" auto-fit recipe (`repeat(auto-fit, minmax(...))`
 *      + `justify-content: center`) still produced too-big tiles on narrower
 *      desktop viewports (1-2 huge cols at 500-600px). User-confirmed.
 *   3. A strict-column grid (`repeat(2|3, 1fr)` + per-tile `max-w-[220px]`
 *      `mx-auto`) followed — but a 1fr cell still let a screenshot's caption
 *      wrap awkwardly and the layout never matched the 9:16 reel shape.
 *
 * The CURRENT contract — a centered, horizontally-scrolling FLEX STRIP (the
 * same shape as the live mode below):
 *   - The strip is an inline-styled flex row: `display: flex` + `gap: 1rem`
 *     + `width: max-content` + `margin-inline: auto`, inside an
 *     `overflow-x-auto` parent. `max-content` makes the strip exactly as wide
 *     as its tiles so `margin-inline: auto` centers it when they fit and the
 *     parent scrolls them when they don't.
 *   - Each tile is a FIXED-WIDTH column: `w-[150px]` (mobile) → `sm:w-[200px]`
 *     (desktop), `shrink-0` so it never squishes. No `max-w` cap needed — the
 *     width is the cap.
 *   - The media box is a `aspect-[9/16]` reel-shaped frame with `object-cover`.
 *   - NO grid, NO auto-fit, NO `1fr` minmax upper bound, NO
 *     `justify-content: center` — those are the historically-buggy recipes the
 *     negative assertions below pin out.
 *
 * These grep-style assertions pin the contract so a future refactor can't
 * silently regress to a grid / auto-fit / `1fr` upper bounds.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const COMPONENT_PATH = path.resolve(
  process.cwd(),
  "portfolio-scaffold/src/components/ExampleUGC.astro",
);

const source = readFileSync(COMPONENT_PATH, "utf-8");

/**
 * Comment-stripped source. The explanatory comments in this component
 * intentionally name the removed-but-historically-buggy recipes (the `1fr`
 * variant, the auto-fit recipe with justify-center) so future maintainers
 * know WHY the strict-cap pattern was adopted. Those mentions must not trip
 * the negative assertions — only live code does.
 *
 * `.astro` files use C-style comments (`/* … *​/`) in the frontmatter +
 * `// …` line comments. Stripping both is sufficient.
 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

/**
 * Reveal.Group is a React island. ExampleUGC.astro passes the grid recipe
 * via `style={...}`, so Reveal.Group MUST forward that `style` prop to the
 * rendered element — otherwise the grid CSS never lands in the DOM and the
 * section silently falls back to the default single-column layout. Codex
 * caught that the original Reveal.Group dropped `style` on the floor; the
 * fix forwards it on both the motion and reduced-motion render paths.
 * These grep-style assertions pin the forwarding contract.
 */
const REVEAL_PATH = path.resolve(
  process.cwd(),
  "portfolio-scaffold/src/components/Reveal.tsx",
);
const revealSource = readFileSync(REVEAL_PATH, "utf-8");

describe("Reveal.Group — forwards style prop to rendered element", () => {
  it("declares `style` on GroupProps so the prop is part of the contract", () => {
    expect(revealSource).toMatch(
      /interface\s+GroupProps[\s\S]*?style\?:\s*CSSProperties/,
    );
  });

  it("destructures and forwards `style` in the motion path", () => {
    // The non-reduce-motion render must pass `style={style}` to the
    // MotionTag — otherwise the inline grid CSS never reaches the DOM.
    expect(revealSource).toMatch(/<MotionTag[\s\S]*?style=\{style\}/);
  });

  it("destructures and forwards `style` in the reduced-motion path", () => {
    // Reduce-motion users get the plain Tag — same forwarding contract.
    expect(revealSource).toMatch(/<Tag\s+className=\{className\}\s+style=\{style\}/);
  });
});

describe("ExampleUGC.astro — centered flex strip + fixed-width tiles", () => {
  it("passes an inline style prop to Reveal.Group (not just Tailwind classes)", () => {
    // Mirrors About.astro's contract: the inline style is the strongest
    // guarantee the strip recipe survives Tailwind JIT pruning and
    // React-island class-name forwarding edge cases.
    const groupOpening = source.match(/<Reveal\.Group\b[\s\S]*?>/);
    expect(groupOpening, "Reveal.Group opening tag not found").not.toBeNull();
    if (groupOpening) {
      expect(groupOpening[0]).toMatch(/\sstyle\s*=\s*\{/);
    }
  });

  it("declares display: flex in the style object (a strip, not a grid)", () => {
    expect(code).toMatch(/display:\s*["']flex["']/);
    // The old grid recipe must be gone from live code.
    expect(code).not.toMatch(/display:\s*["']grid["']/);
  });

  it("centers the strip with width: max-content + margin-inline: auto", () => {
    // `max-content` sizes the strip to its tiles so `margin-inline: auto`
    // centers it when they fit; the `overflow-x-auto` parent scrolls them
    // when they don't. No column count — the strip grows with item count.
    expect(code).toMatch(/width:\s*["']max-content["']/);
    expect(code).toMatch(/marginInline:\s*["']auto["']/);
    expect(code).toMatch(/gap:\s*["']1rem["']/);
  });

  it("does NOT use auto-fit anywhere in live code", () => {
    // The previous "always-capped" recipe used auto-fit; that produced
    // too-big tiles on narrower desktop viewports. The strict-col grid
    // is intentionally deterministic. Comments may mention auto-fit as
    // historical context — only live code is asserted.
    expect(code).not.toMatch(/repeat\(\s*auto-fit/);
    expect(code).not.toMatch(/repeat\(\s*auto-fill/);
  });

  it("does NOT use a `1fr` track upper bound on a minmax() call", () => {
    // The original `minmax(min(100%, 240px), 1fr)` recipe shipped a live
    // bug. Any minmax with `1fr` as the upper bound is the same failure
    // mode and must not reappear. (Bare `1fr` outside minmax — like the
    // current `repeat(3, 1fr)` — is the correct strict-col idiom.)
    expect(code).not.toMatch(/minmax\([\s\S]*?,\s*1fr\s*\)/);
    expect(code).not.toContain("minmax(min(100%, 240px), 1fr)");
    expect(code).not.toContain("minmax(min(100%,240px), 1fr)");
  });

  it("does NOT use `justify-content: center` on the grid", () => {
    // History: the auto-fit grid needed `justify-content: center` because
    // the auto-fit track total could be narrower than the container so
    // extra space had to live in the outer gutters. The strict-col grid
    // fills its container by design (each cell is 1fr), and each tile is
    // individually centered in its cell via `mx-auto` on the Reveal.Item.
    // Matches the About.astro contract.
    expect(code).not.toMatch(/justifyContent\s*:/);
    expect(code).not.toMatch(/justify-content\s*:/);
  });

  it("sizes every Reveal.Item as a fixed-width, non-shrinking tile (w-[150px] → sm:w-[200px], shrink-0)", () => {
    // The tile width IS the cap — a fixed 150px (mobile) / 200px (desktop)
    // column that `shrink-0` keeps from squishing inside the flex strip. No
    // `max-w` cap is needed because the tile can't grow past its set width.
    //
    // Use the comment-stripped `code` (not raw `source`) so a doc-comment
    // mention like `<Reveal.Item>` doesn't get picked up by the opening-
    // tag regex.
    const itemOpenings = code.match(/<Reveal\.Item\b[\s\S]*?>/g) ?? [];
    expect(itemOpenings.length).toBeGreaterThan(0);
    for (const opening of itemOpenings) {
      expect(opening).toContain("w-[150px]");
      expect(opening).toContain("sm:w-[200px]");
      expect(opening).toContain("shrink-0");
    }
  });

  it("does NOT carry the old max-w-[320px] cap on Reveal.Item (the strict-cap pattern replaces it)", () => {
    // The previous recipe used a per-tile `max-w-[320px]` as a backstop
    // for the auto-fit grid (which could in theory grow tracks beyond
    // 320px). The strict-cap pattern uses 220px instead — pin out the
    // old value so a future refactor that reverts the per-tile cap
    // doesn't quietly half-revert this fix. Comment-stripped to ignore
    // any historical mention in doc-strings.
    const itemOpenings = code.match(/<Reveal\.Item\b[\s\S]*?>/g) ?? [];
    for (const opening of itemOpenings) {
      expect(opening).not.toContain("max-w-[320px]");
    }
  });

  it("frames each tile's media as a 9:16 reel shape (aspect-[9/16], object-cover)", () => {
    // UGC is shot vertical; a fixed `aspect-[9/16]` reel frame with
    // `object-cover` keeps every tile uniform regardless of the source
    // screenshot's proportions, so one odd image can't shove neighbours.
    expect(code).toMatch(/aspect-\[9\/16\]/);
    expect(code).not.toMatch(/aspect-\[4\/5\]/);
    expect(code).toContain("object-cover");
  });
});
