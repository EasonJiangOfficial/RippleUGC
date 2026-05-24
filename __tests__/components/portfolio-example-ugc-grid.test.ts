/**
 * Component contract test for portfolio-scaffold/src/components/ExampleUGC.astro.
 *
 * History (two rounds of bugs this file pins fixes for):
 *
 *   1. Original `items.length >= 4` branch flipped between a CAPPED grid
 *      (`minmax(min(100%, 240px), 320px)`) and a STRETCH grid
 *      (`minmax(min(100%, 240px), 1fr)`). The `1fr` upper bound blew each
 *      tile up to viewport width on a 375px iPhone-SE viewport when N >= 4.
 *      The first fix collapsed the branch and ALWAYS used the capped
 *      auto-fit recipe (`repeat(auto-fit, minmax(min(100%, 240px), 320px))`)
 *      with `justify-content: center` so unused horizontal space lived in
 *      gutters, not inside tiles.
 *
 *   2. The "always-capped" auto-fit recipe LOOKED safe but produced too-big
 *      tiles on narrower desktop viewports. At a 900px tablet width, auto-
 *      fit fit exactly 3 tracks of 300px each (each track at its 240-320px
 *      upper bound). At a 500-600px window, 1-2 cols of 240-320px were
 *      HUGE. User-confirmed via screenshot.
 *
 * The CURRENT contract — the strict-cap pattern adopted from About.astro:
 *   - HARD column count via inline CSSProperties (no auto-fit):
 *       * 1-2 items  → `repeat(2, 1fr)`
 *       * 3+ items   → `repeat(3, 1fr)`
 *   - Per-tile HARD cap on each <Reveal.Item>: `max-w-[220px]` + `mx-auto`
 *     so the 1fr cell width is irrelevant — the thumb stays compact and
 *     centered. About uses 200px (lifestyle photos); ExampleUGC uses 220px
 *     (screenshot thumbs need slightly more pixel real estate to keep text
 *     readable).
 *   - NO `justify-content: center` (with strict cols + per-tile mx-auto,
 *     centering is per-cell, not section-wide).
 *
 * These grep-style assertions pin the contract so a future refactor can't
 * silently regress to auto-fit / `1fr` upper bounds / removed per-tile cap.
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

describe("ExampleUGC.astro — STRICT-column grid (no auto-fit) + per-tile cap", () => {
  it("passes an inline style prop to Reveal.Group (not just Tailwind classes)", () => {
    // Mirrors About.astro's contract: the inline style is the strongest
    // guarantee the grid recipe survives Tailwind JIT pruning and
    // React-island class-name forwarding edge cases.
    const groupOpening = source.match(/<Reveal\.Group\b[\s\S]*?>/);
    expect(groupOpening, "Reveal.Group opening tag not found").not.toBeNull();
    if (groupOpening) {
      expect(groupOpening[0]).toMatch(/\sstyle\s*=\s*\{/);
    }
  });

  it("declares display: grid in the style object", () => {
    expect(code).toMatch(/display:\s*["']grid["']/);
  });

  it("uses a STRICT column count (no auto-fit) — 2 cols for ≤2 items, 3 cols otherwise", () => {
    // The strict-cap pattern adopted from About.astro. Per-cell centering
    // via mx-auto on each Reveal.Item; no auto-fit guessing.
    expect(code).toMatch(/repeat\(\s*3\s*,\s*1fr\s*\)/);
    expect(code).toMatch(/repeat\(\s*2\s*,\s*1fr\s*\)/);
    // Belt + braces: the 1-2 item branch must depend on items.length.
    expect(code).toMatch(/items\.length\s*<=\s*2/);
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

  it("caps every Reveal.Item at max-w-[220px] with mx-auto so no tile can sprawl", () => {
    // HARD per-tile cap. Even on a 1500px desktop viewport with each 1fr
    // cell ~400-500px wide, the tile stays a 220px thumb (centered in its
    // cell via mx-auto). 220px is slightly larger than About's 200px to
    // reflect that these are screenshot thumbs with readable text, not
    // lifestyle photography.
    //
    // Use the comment-stripped `code` (not raw `source`) so a doc-comment
    // mention like `<Reveal.Item>` doesn't get picked up by the opening-
    // tag regex.
    const itemOpenings = code.match(/<Reveal\.Item\b[\s\S]*?>/g) ?? [];
    expect(itemOpenings.length).toBeGreaterThan(0);
    for (const opening of itemOpenings) {
      expect(opening).toContain("max-w-[220px]");
      expect(opening).toContain("mx-auto");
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

  it("preserves aspect-[4/5] portrait shape on the image wrapper", () => {
    // Viral screenshots are portrait by shape; the per-tile aspect ratio
    // ensures a screenshot with extreme proportions can't shove neighbours
    // off-screen.
    expect(code).toMatch(/aspect-\[4\/5\]/);
  });
});
