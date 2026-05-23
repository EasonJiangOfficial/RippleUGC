/**
 * Component contract test for portfolio-scaffold/src/components/ExampleUGC.astro.
 *
 * This file used to branch its grid-template-columns on item count:
 *   - items.length >= 4  → minmax(min(100%, 240px), 1fr)   ← STRETCH variant
 *   - items.length <  4  → minmax(min(100%, 240px), 320px) ← CAPPED variant
 *
 * The `1fr` variant shipped a live bug: on a 375px viewport with N ≥ 4
 * items, the grid wraps to ONE column and `1fr` resolved that single track
 * to viewport-width, so every screenshot rendered full-bleed and stacked
 * vertically (user-confirmed via screenshot).
 *
 * The fix is to ALWAYS use the capped variant. These grep-style tests pin
 * the component to the capped layout so a future refactor can't silently
 * re-introduce the `1fr` variant.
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
 * intentionally name the removed-but-historically-buggy `1fr` recipe so
 * future maintainers know WHY the threshold was removed. Those mentions
 * must not trip the "no `1fr` variant" assertions — only live code does.
 *
 * `.astro` files use C-style comments (`/* … *​/`) in the frontmatter +
 * `// …` line comments. Stripping both is sufficient — JSX-expression
 * blocks don't carry comments that contain CSS strings.
 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

/**
 * Reveal.Group is a React island. ExampleUGC.astro passes the grid
 * recipe via `style={...}`, so Reveal.Group MUST forward that `style` prop
 * to the rendered element — otherwise the grid CSS never lands in the DOM
 * and the section silently falls back to the default `display: grid`
 * single-column layout. Codex caught that the original Reveal.Group
 * dropped `style` on the floor; the fix forwards it. These grep-style
 * assertions pin the forwarding contract.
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

describe("ExampleUGC.astro — always-capped grid", () => {
  it("declares the capped 320px upper-bound grid variant", () => {
    // Accept either form — the CSS string (`grid-template-columns: ...`)
    // for native elements OR the React CSSProperties form
    // (`gridTemplateColumns: "..."`) for the React-island `Reveal.Group`,
    // which is what the live code uses because `Reveal.Group` is a React
    // component (a string-style prop would be ignored by React).
    expect(code).toMatch(
      /(grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*240px\),\s*320px\)\)|gridTemplateColumns:\s*["'`][^"'`]*repeat\(auto-fit,\s*minmax\(min\(100%,\s*240px\),\s*320px\)\))/,
    );
  });

  it("uses justify-content: center so unused space lives in the gutters", () => {
    // Same dual-form acceptance as above.
    expect(code).toMatch(/justify-content:\s*center|justifyContent:\s*["'`]center["'`]/);
  });

  it("does NOT contain the stretchy `1fr` grid variant in live code", () => {
    // Scope to comment-stripped source — the historical mention of the
    // removed `1fr` recipe in the explanatory comment block is allowed
    // (it documents WHY this fix exists) but the LIVE code must not
    // contain it.
    //
    // Match any auto-fit recipe where the upper bound is `1fr`, regardless
    // of nesting depth in the lower bound (handles `min(100%, 240px)` or
    // a plain px value, with or without inner spacing).
    expect(code).not.toMatch(
      /repeat\(\s*auto-fit\s*,\s*minmax\([\s\S]*?,\s*1fr\s*\)/,
    );
    // Belt + braces: the exact original recipe must never reappear.
    expect(code).not.toContain("minmax(min(100%, 240px), 1fr)");
    expect(code).not.toContain("minmax(min(100%,240px), 1fr)");
  });

  it("does NOT branch the grid style on items.length", () => {
    // Threshold logic was the root cause — N items above the threshold
    // flipped to the broken variant. The fix removes the branch entirely
    // so the grid is identical regardless of item count.
    //
    // The module-level `code` const has comments stripped — the
    // historical mention "an earlier version branched on
    // `items.length >= 4`" lives in a comment and is allowed. The
    // `items.length > 0` guard around the whole section render is also
    // allowed — it's the empty-state conditional, NOT grid-style
    // branching.
    expect(code).not.toMatch(/items\.length\s*>=\s*\d+/);
    // No ternary that picks between two grid-template-columns strings.
    expect(code).not.toMatch(
      /grid-template-columns[\s\S]{0,200}\?[\s\S]{0,200}grid-template-columns/,
    );
  });

  it("preserves the per-tile 320px max-width cap on each Reveal.Item", () => {
    // Defense in depth: even if the grid track were ever > 320px, the
    // per-tile `max-w-[320px]` keeps the image from stretching. Scope the
    // assertion to the `Reveal.Item` opening tag so the cap is provably
    // attached to the tile (not a stray match elsewhere in the file).
    const revealItemMatch = source.match(
      /<Reveal\.Item[^>]*class="[^"]*"/,
    );
    expect(revealItemMatch, "Reveal.Item opening tag not found").not.toBeNull();
    if (revealItemMatch) {
      expect(revealItemMatch[0]).toContain("max-w-[320px]");
    }
  });
});
