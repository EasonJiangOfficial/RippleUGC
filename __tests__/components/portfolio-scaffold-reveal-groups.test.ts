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
  // Match `style={…}` BUT reject `style={undefined}` / `style={null}`
  // explicitly. Codex external audit P1: the previous bare-existence check
  // would false-pass `style={undefined}` paired with an unrelated
  // `display: "grid"` reference elsewhere in the same file.
  const styleMatch = raw.match(/\sstyle\s*=\s*\{\s*([\s\S]*?)\s*\}/);
  const styleValue = styleMatch?.[1]?.trim() ?? "";
  const hasInlineStyle =
    styleMatch !== null &&
    styleValue !== "undefined" &&
    styleValue !== "null" &&
    styleValue !== "";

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
    // CSSProperties object MUST declare an EXPLICIT layout — `display: "grid"`
    // (or `gridTemplateColumns`) for a grid, OR `display: "flex"` for a strip
    // (e.g. ExampleUGC's centered, horizontally-scrolling reel row). Both
    // prevent the bug this test guards: a wrapper that inherits the default
    // `display: block` and stacks its children at viewport width. A `style`
    // prop that only carries unrelated CSS (e.g. `style={{ color: "red" }}`)
    // wouldn't fix it — codex caught that the bare-style check would false-pass.
    //
    // Hardening (codex external audit P1): strip block + line comments
    // before searching, otherwise a `// display: "grid"` reference in a
    // doc-string would falsely satisfy the check.
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    const fileDeclaresExplicitLayout =
      /display:\s*["']grid["']/.test(codeOnly) ||
      /gridTemplateColumns\s*:/.test(codeOnly) ||
      /display:\s*["']flex["']/.test(codeOnly);

    describe(fileName, () => {
      for (let i = 0; i < openings.length; i += 1) {
        const opening = analyzeOpening(openings[i] ?? "");
        const label =
          openings.length === 1
            ? "the <Reveal.Group> opening tag"
            : `<Reveal.Group> opening tag #${i + 1}`;

        it(`${label} has explicit layout (inline grid/flex style, grid+cols class, or self-laying-out child)`, () => {
          const passesInlineStyle =
            opening.hasInlineStyle && fileDeclaresExplicitLayout;
          const passes =
            passesInlineStyle ||
            opening.hasGridClass ||
            SELF_LAYOUT_CHILD_ALLOWLIST.has(fileName);
          expect(
            passes,
            `${fileName} <Reveal.Group> at index ${i} is missing an explicit layout signal.\n` +
              `Tag: ${opening.raw}\n` +
              `Pass one of:\n` +
              `  1. style={layoutStyle} prop, AND declare display: "grid" / ` +
              `gridTemplateColumns / display: "flex" somewhere in the same file ` +
              `(typically as a CSSProperties const above the markup).\n` +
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

describe("About.astro — STRICT 2-column collage grid (no auto-fit)", () => {
  const aboutPath = path.join(COMPONENTS_DIR, "About.astro");
  const source = readFileSync(aboutPath, "utf-8");
  const codeStripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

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

  it("declares display: grid in the style object", () => {
    expect(source).toMatch(/display:\s*["']grid["']/);
  });

  it("uses a STRICT `repeat(2, 1fr)` grid (no auto-fit guesswork)", () => {
    // User-confirmed live desktop bug: the previous
    // `repeat(auto-fit, minmax(min(100%, 240px), 320px))` recipe was
    // unsafe inside the About section's asymmetric `lg:grid-cols-[1fr_0.9fr]`
    // parent. At narrow desktop viewports the photo column resolved to
    // ~540-680px wide and auto-fit collapsed to a SINGLE 320px column,
    // leaving an aspect-square 320×320 photo per row stacked vertically.
    // The fix is to use a HARD 2-column grid at every viewport so the
    // layout is identical regardless of container width.
    expect(codeStripped).toMatch(/repeat\(\s*2\s*,\s*1fr\s*\)/);
    // Pin: no auto-fit anywhere in live code — the strict 2-col grid is
    // intentionally deterministic.
    expect(codeStripped).not.toMatch(/repeat\(\s*auto-fit/);
    // Pin: the historic 320px upper bound is gone from live code (the
    // per-tile cap now lives on each Reveal.Item via `max-w-[200px]`).
    expect(codeStripped).not.toMatch(/minmax\([^)]*,\s*320px\s*\)/);
  });

  it("does NOT use `justify-content: center` (with 2 fixed cols + per-tile max-w, centering is per-cell via mx-auto)", () => {
    // History: the auto-fit grid needed `justify-content: center` because
    // the auto-fit track total could be narrower than the container, so
    // extra space had to live in the outer gutters. The strict 2-col grid
    // fills the container by design (each cell is 1fr), and each tile is
    // individually centered in its cell via `mx-auto` on the Reveal.Item.
    // A redundant `justify-content: center` on the grid is harmless but
    // we pin it OUT to keep the contract explicit.
    expect(codeStripped).not.toMatch(/justifyContent\s*:/);
  });

  it("caps every Reveal.Item at max-w-[200px] so no photo can sprawl", () => {
    // HARD per-tile cap. Even on a 1300px desktop viewport with a ~680px
    // photo column, the tile stays a small 200px thumb (centered in its
    // 1fr cell via mx-auto).
    const itemOpenings = source.match(/<Reveal\.Item\b[\s\S]*?>/g) ?? [];
    expect(itemOpenings.length).toBeGreaterThan(0);
    for (const opening of itemOpenings) {
      expect(opening).toContain("max-w-[200px]");
      expect(opening).toContain("mx-auto");
    }
  });

  it("uses aspect-[4/5] portrait (not aspect-square) for non-spine tiles", () => {
    // 200px × 200px squares read as too chunky on a 2×2 grid. Portrait 4:5
    // (200×250) feels editorial and less square-heavy.
    expect(codeStripped).toMatch(/aspect-\[4\/5\]/);
    // Pin: no aspect-square in live code (only the 3-photo spine uses 3/5).
    expect(codeStripped).not.toMatch(/aspect-square/);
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
    expect(codeStripped).not.toMatch(/collage\.length\s*>=\s*3/);
    expect(codeStripped).not.toMatch(/i\s*%\s*3\s*===\s*0/);
  });
});

/**
 * Extract every `if (reduceMotion) { … }` body from a TS/TSX source string
 * using balanced-brace scanning. Required because a non-greedy `\{…\}`
 * regex stops at the first JSX expression `}` (e.g. `{className}`) and
 * misses props that follow.
 */
function extractIfReduceMotionBlocks(source: string): string[] {
  const blocks: string[] = [];
  const opener = /if\s*\(\s*reduceMotion\s*\)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(source)) !== null) {
    const startBody = match.index + match[0].length - 1; // index of '{'
    let depth = 0;
    for (let i = startBody; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          blocks.push(source.slice(startBody, i + 1));
          break;
        }
      }
    }
  }
  return blocks;
}

/**
 * Extract every `<MotionTag …>` opening tag (including multi-line bodies
 * with JSX expressions). Uses balanced-brace scanning to skip past `{…}`
 * expressions so a `>` inside an expression doesn't truncate the tag.
 */
function extractMotionTagOpenings(source: string): string[] {
  const tags: string[] = [];
  const opener = /<MotionTag\b/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(source)) !== null) {
    const start = match.index;
    let depth = 0;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      else if (ch === ">" && depth === 0) {
        tags.push(source.slice(start, i + 1));
        break;
      }
    }
  }
  return tags;
}

describe("Reveal.tsx — Reveal.Group MUST forward `style` to both render paths", () => {
  // Codex external audit P1: About.astro's runtime grid fix depends on
  // `Reveal.Group` forwarding its `style` prop to the rendered element on
  // BOTH the motion path AND the reduced-motion path. The earlier contract
  // test only pinned About.astro source — a future refactor that removed
  // `style={style}` from `Reveal.tsx` would silently re-break the layout
  // bug. Pin the forwarding contract here so any drop is caught at test
  // time, no DOM render needed.
  const revealPath = path.join(COMPONENTS_DIR, "Reveal.tsx");
  const revealSource = readFileSync(revealPath, "utf-8");

  // Strip comments before searching so a doc-string reference to
  // "style is forwarded" can't false-pass the assertions.
  const codeOnly = revealSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

  it("GroupProps declares an optional `style?: CSSProperties` prop", () => {
    expect(codeOnly).toMatch(/style\?\s*:\s*CSSProperties/);
  });

  it("Group function consumes the `style` prop", () => {
    // Either explicit destructuring or `props.style` use is acceptable —
    // both signal the prop is being read out of props.
    const destructures =
      /const\s*\{[^}]*\bstyle\b[^}]*\}\s*=\s*props/.test(codeOnly);
    const dotAccess = /\bprops\.style\b/.test(codeOnly);
    expect(
      destructures || dotAccess,
      "Reveal.tsx Group(...) does not consume the `style` prop — About.astro's grid fix depends on it.",
    ).toBe(true);
  });

  it("forwards `style` on the reduced-motion render path", () => {
    // The reduced-motion branch of `Group(...)` returns a plain `<Tag>`.
    // It MUST pass style through, otherwise users with
    // prefers-reduced-motion see a wrapper with no grid recipe and
    // About.astro's collage breaks.
    const blocks = extractIfReduceMotionBlocks(codeOnly);
    expect(
      blocks.length,
      "no `if (reduceMotion)` block found in Reveal.tsx",
    ).toBeGreaterThan(0);
    // At least one reduced-motion block — the Group's — must forward style.
    const anyForwardsStyle = blocks.some((block) =>
      /style\s*=\s*\{\s*style\s*\}/.test(block),
    );
    expect(
      anyForwardsStyle,
      "Reveal.Group reduced-motion path does not forward `style` — About.astro's grid will silently break for users with prefers-reduced-motion.",
    ).toBe(true);
  });

  it("forwards `style` on the motion (Framer Motion) render path", () => {
    // The motion path renders `<MotionTag …>`. It must pass `style={style}`.
    const motionTagOpens = extractMotionTagOpenings(codeOnly);
    expect(
      motionTagOpens.length,
      "no <MotionTag> usage found in Reveal.tsx",
    ).toBeGreaterThan(0);
    const anyForwardsStyle = motionTagOpens.some((tag) =>
      /style\s*=\s*\{\s*style\s*\}/.test(tag),
    );
    expect(
      anyForwardsStyle,
      "no <MotionTag> in Reveal.tsx forwards `style={style}` — Reveal.Group's motion path will drop the inline grid recipe and About.astro's collage will break.",
    ).toBe(true);
  });
});
