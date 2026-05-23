/**
 * Contract test for every portfolio-scaffold component that uses
 * `<Reveal.Group>` to wrap a list of N children.
 *
 * Why this exists
 * ---------------
 * `Reveal.Group` is a React island. When Astro renders it, the wrapping
 * `<div>` (or `<ul>` / `<section>`) lands in the DOM with whatever
 * `className` + `style` the scaffold passed it — and nothing else. If a
 * scaffold component forgets to pass an explicit grid recipe, the wrapper
 * inherits the browser default (`display: block`) and the children stack
 * as block elements at viewport-width. On a 375px iPhone-SE viewport that
 * means each image renders giant and stacked vertically (the exact live
 * bug ExampleUGC.astro shipped, and About.astro followed).
 *
 * Rule
 * ----
 * Every `<Reveal.Group>` opening tag in a scaffold component MUST pass at
 * least ONE of these layout signals:
 *   1. An inline `style={...}` prop (the strongest guarantee — survives
 *      Tailwind JIT pruning, dynamic class composition, and React-island
 *      class-name forwarding edge cases).
 *   2. A `class=` (or `className=`) value that includes BOTH the literal
 *      token `grid` AND a column-track utility (`grid-cols-N`,
 *      `md:grid-cols-N`, or `repeat(...)`). The bare `grid` token isn't
 *      enough — without column tracks the wrapper collapses to a single
 *      auto-column on mobile, which is the exact failure mode this test
 *      exists to prevent. This is the path used by `Testimonials.astro`
 *      and is acceptable as long as the classes are drawn from a static
 *      allowlist so Tailwind's JIT keeps them.
 *   3. Wraps a child element that is intrinsically self-laying-out (`<ul>`
 *      with `flex` / `divide-y`, marquee strip, etc.). Rendering its
 *      children inside a wrapper that already has layout is fine.
 *
 * This test enforces (1) or (2) for the grid-style use cases, and
 * tolerates (3) for the explicit list of components that use it.
 *
 * The check is pure-text (no DOM render needed), in line with the existing
 * `portfolio-example-ugc-grid.test.ts` pattern.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

const COMPONENTS_DIR = path.resolve(
  process.cwd(),
  "portfolio-scaffold/src/components",
);

/** Read every .astro file in the scaffold components directory. */
function listAstroComponents(): string[] {
  return readdirSync(COMPONENTS_DIR)
    .filter((name) => name.endsWith(".astro"))
    .filter((name) => {
      const fullPath = path.join(COMPONENTS_DIR, name);
      return statSync(fullPath).isFile();
    })
    .map((name) => path.join(COMPONENTS_DIR, name));
}

/**
 * Components where `Reveal.Group` intentionally wraps a self-laying-out
 * child (rule 3 above). The wrapper itself doesn't need to be a grid
 * because the immediate child already declares layout.
 *
 *   BrandBreakdown.astro — wraps a `<ul class="divide-y ...">` (vertical
 *     stack of full-width rows, not a grid).
 *   NicheTags.astro       — wraps a `<ul class="flex flex-wrap gap-3">`
 *     (pill row that wraps; the `<ul>` declares the layout).
 */
const SELF_LAYOUT_CHILD_ALLOWLIST: ReadonlySet<string> = new Set([
  "BrandBreakdown.astro",
  "NicheTags.astro",
]);

/**
 * Extract every `<Reveal.Group ...>` opening tag from a source string.
 * Handles multi-line attribute lists.
 */
function findRevealGroupOpenings(source: string): string[] {
  // Greedy-up-to-`>`, ignoring `>` inside curly-brace expressions. The
  // scaffold uses simple JSX-style props (no nested `>` in attribute
  // values) so a non-greedy match to the next `>` is sufficient.
  const matches = source.match(/<Reveal\.Group\b[^>]*>/g);
  return matches ?? [];
}

interface OpeningTag {
  /** Raw text of the opening tag. */
  raw: string;
  /** Whether the tag carries an inline `style={...}` prop. */
  hasInlineStyle: boolean;
  /** Whether the tag carries a grid-bearing class / className. */
  hasGridClass: boolean;
}

/**
 * Parse a single opening tag for the layout signals we care about.
 *
 * Acceptance criteria for `hasGridClass`: the class attribute must contain
 * BOTH the literal token `grid` AND a column-count token (either a
 * Tailwind `grid-cols-…` utility or a `repeat(...)` recipe). A bare
 * `grid` token isn't enough — without explicit column tracks the wrapper
 * still collapses to a single-column auto-grid on mobile, which is the
 * exact failure mode the test exists to catch.
 *
 * `className=` is also accepted because the React-island contract allows
 * either spelling — Astro forwards `class` onto islands, but a future
 * scaffold author could legitimately write `className=` directly. The
 * regex covers both.
 */
function analyzeOpening(raw: string): OpeningTag {
  const hasInlineStyle = /\sstyle\s*=\s*\{/.test(raw);

  const classAttrMatch = raw.match(
    /\s(?:class(?::list)?|className)\s*=\s*("[^"]*"|'[^']*'|\{[\s\S]*?\})/,
  );
  const classValue = classAttrMatch?.[1] ?? "";
  const hasGridToken = /\bgrid\b/.test(classValue);
  const hasColumnTracks =
    /\bgrid-cols-/.test(classValue) || /\brepeat\(/.test(classValue);
  const hasGridClass = hasGridToken && hasColumnTracks;

  return { raw, hasInlineStyle, hasGridClass };
}

describe("portfolio-scaffold — every Reveal.Group has explicit layout", () => {
  const componentPaths = listAstroComponents();

  it("discovers at least one scaffold component (sanity check)", () => {
    expect(componentPaths.length).toBeGreaterThan(0);
  });

  for (const componentPath of componentPaths) {
    const fileName = path.basename(componentPath);
    const source = readFileSync(componentPath, "utf-8");
    const openings = findRevealGroupOpenings(source);

    if (openings.length === 0) {
      // Components that don't use Reveal.Group are out of scope.
      continue;
    }

    // When a component uses `style={...}` on Reveal.Group, the inline
    // CSSProperties object MUST declare `display: "grid"` (or set
    // `gridTemplateColumns`) somewhere in the same file. A `style` prop
    // that only carries unrelated CSS (e.g. `style={{ color: "red" }}`)
    // wouldn't fix the bug — codex caught that the bare-style check would
    // false-pass.
    const fileDeclaresGridRecipe =
      /display:\s*["']grid["']/.test(source) ||
      /gridTemplateColumns\s*:/.test(source);

    describe(fileName, () => {
      for (let i = 0; i < openings.length; i += 1) {
        const opening = analyzeOpening(openings[i] ?? "");
        const label =
          openings.length === 1
            ? "the <Reveal.Group> opening tag"
            : `<Reveal.Group> opening tag #${i + 1}`;

        it(`${label} has explicit layout (inline grid style, grid+cols class, or self-laying-out child)`, () => {
          const passesInlineStyle =
            opening.hasInlineStyle && fileDeclaresGridRecipe;
          const passes =
            passesInlineStyle ||
            opening.hasGridClass ||
            SELF_LAYOUT_CHILD_ALLOWLIST.has(fileName);
          expect(
            passes,
            `${fileName} <Reveal.Group> at index ${i} is missing an explicit grid layout signal.\n` +
              `Tag: ${opening.raw}\n` +
              `Pass one of:\n` +
              `  1. style={gridStyle} prop, AND declare display: "grid" or ` +
              `gridTemplateColumns somewhere in the same file (typically as a ` +
              `CSSProperties const above the markup).\n` +
              `  2. class / className with BOTH the literal token "grid" AND ` +
              `column-track classes (grid-cols-N / md:grid-cols-N / repeat(...)).\n` +
              `  3. Wrap a self-laying-out child (e.g. <ul class="flex flex-wrap">) ` +
              `and add this filename to SELF_LAYOUT_CHILD_ALLOWLIST with a comment ` +
              `explaining why.`,
          ).toBe(true);
        });
      }
    });
  }
});

describe("About.astro — capped 320px collage grid", () => {
  const aboutPath = path.join(COMPONENTS_DIR, "About.astro");
  const source = readFileSync(aboutPath, "utf-8");

  it("passes an inline style prop to Reveal.Group (not just Tailwind classes)", () => {
    // The historical live bug: About.astro shipped with `class:list` only
    // and no inline `style`. The deployed React island rendered a bare
    // wrapper with no `display: grid` (Tailwind class drop / island
    // forwarding edge case), and the 4 lifestyle photos stacked
    // viewport-width. Pin the inline-style contract.
    const groupOpening = source.match(/<Reveal\.Group\b[\s\S]*?>/);
    expect(groupOpening, "Reveal.Group opening tag not found").not.toBeNull();
    if (groupOpening) {
      expect(groupOpening[0]).toMatch(/\sstyle\s*=\s*\{/);
    }
  });

  it("declares display: grid + capped 320px tracks in the style object", () => {
    expect(source).toMatch(/display:\s*["']grid["']/);
    expect(source).toMatch(/minmax\(\s*0\s*,\s*320px\s*\)/);
  });

  it("centers the collage so unused space lives in the gutters", () => {
    expect(source).toMatch(/justifyContent:\s*["']center["']/);
  });

  it("caps every Reveal.Item at max-w-[320px] so no photo can sprawl", () => {
    // Defense in depth: even if the parent grid recipe somehow failed,
    // each tile is independently capped.
    const itemOpenings = source.match(/<Reveal\.Item\b[\s\S]*?>/g) ?? [];
    expect(itemOpenings.length).toBeGreaterThan(0);
    for (const opening of itemOpenings) {
      expect(opening).toContain("max-w-[320px]");
    }
  });

  it("gates the row-span asymmetry to the 3-photo case only", () => {
    // History: the row-span originally fired on `i % 3 === 0` (matching
    // both index 0 AND 3). With 4 photos in a 2-col grid that gave the
    // 4th photo a phantom solo row. Codex round-2 caught a follow-up bug
    // where `collage.length >= 3 && i === 0` still made the 4-photo case
    // unbalanced (portrait spine in col 1, photos 2+3 in col 2, photo 4
    // alone on row 3). The correct gate is `collage.length === 3`. Pin
    // it so a future refactor can't silently re-introduce either bug.
    expect(source).toMatch(/collage\.length\s*===\s*3\s*&&\s*i\s*===\s*0/);
    // Belt + braces: the buggy >=3 form must not reappear in live code.
    const codeStripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    expect(codeStripped).not.toMatch(/collage\.length\s*>=\s*3/);
    expect(codeStripped).not.toMatch(/i\s*%\s*3\s*===\s*0/);
  });
});
