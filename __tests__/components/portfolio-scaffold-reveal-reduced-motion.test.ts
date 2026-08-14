/**
 * `Reveal` / `Reveal.Item` (portfolio-scaffold/src/components/Reveal.tsx)
 * are the scroll-in wrappers used across every generated portfolio page.
 * Their old reduced-motion branches swapped the rendered tree —
 * `motion.div` (Astro's static build; framer's useReducedMotion() is
 * always falsy there, no `window`) vs a plain tag (client, once the real
 * media query resolves synchronously on the very first hydration pass).
 * That's a genuine hydration mismatch on the `style` attribute (framer
 * bakes `opacity: 0` / an offset transform / an optional blur filter into
 * the build-time HTML), and React explicitly does NOT patch style
 * mismatches up ("This won't be patched up") — the section stayed stuck
 * at the build's `opacity: 0` forever for reduced-motion users. Same flaw
 * as the one fixed on /editors (see 39fc4ddc0), reproduced independently
 * here because this is a separate Astro toolchain.
 *
 * The fix: `Reveal` and `Reveal.Item` always render `motion.div` (same
 * tree on both paths — `reduceMotion` only zeroes the transition duration,
 * a value, not the shape) and carry a `.reveal-fx` class that
 * global.css forces to full, static visibility under
 * `@media (prefers-reduced-motion: reduce)` — no hydration agreement
 * needed at all.
 *
 * Why this test is pure-text (no DOM render), like its sibling
 * `portfolio-scaffold-reveal-groups.test.ts`: `portfolio-scaffold/` ships
 * its OWN copy of `react` in `portfolio-scaffold/node_modules` (a separate
 * Astro toolchain, not reachable from the Next app / root suite). Node
 * resolves `Reveal.tsx`'s `import { useReducedMotion } from
 * "framer-motion"` against THAT copy, while `@testing-library/react`'s
 * `render()` in the root suite runs against the ROOT copy of
 * `react-dom` — two physical React instances in one process, which trips
 * "Invalid hook call" the moment `useReducedMotion()` (itself a hook) runs.
 * The root suite deliberately excludes `portfolio-scaffold/**` from test
 * discovery for exactly this reason; actually rendering the component here
 * would require Astro's own test runner, which doesn't exist (see the
 * README of this test / the executor report: `portfolio-scaffold/` has no
 * `test` script). Runtime, on-screen visibility is instead verified with
 * Playwright/Chromium against the Astro dev server + `astro build`.
 *
 * `Reveal.Group` is NOT covered here on purpose: its own `hidden` variant
 * sets no properties on itself (only its `Item` descendants animate), so
 * its element never carries a hiding inline style and it isn't part of
 * this bug. Its `if (reduceMotion)` early return is pinned by the
 * unrelated style-forwarding contract in
 * `portfolio-scaffold-reveal-groups.test.ts` and is deliberately left
 * untouched — see the comment on `Group` in Reveal.tsx.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const revealPath = path.resolve(
  process.cwd(),
  "portfolio-scaffold/src/components/Reveal.tsx",
);
const source = readFileSync(revealPath, "utf-8");
const codeOnly = source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

/** Balanced-brace scan for a `function <marker>(` (or default-export) body. */
function bodyAfter(marker: string): string {
  const start = codeOnly.indexOf(marker);
  expect(start, `"${marker}" not found in Reveal.tsx`).toBeGreaterThan(-1);
  let depth = 0;
  let bodyStart = -1;
  for (let i = start; i < codeOnly.length; i += 1) {
    const ch = codeOnly[i];
    if (ch === "{") {
      if (depth === 0) bodyStart = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return codeOnly.slice(bodyStart, i + 1);
    }
  }
  throw new Error(`unbalanced braces scanning "${marker}"`);
}

describe("Reveal.tsx — Reveal and Reveal.Item never branch their element tree on reduceMotion", () => {
  // The whole bug class is a JS branch that swaps the rendered tag between
  // build time (Astro static SSG, reduceMotion always falsy) and the
  // client's first hydration (real value). Assert directly that Reveal()
  // and Item() contain no `if (reduceMotion)` early return and that both
  // unconditionally render `<MotionTag>` carrying the `reveal-fx` class —
  // only `Group()` may branch (see its docblock; a different, unrelated
  // style-forwarding contract, pinned separately).

  it("Reveal's default export renders unconditionally via MotionTag with reveal-fx (no reduceMotion branch)", () => {
    const body = bodyAfter("export default function Reveal(");
    expect(body).not.toMatch(/if\s*\(\s*reduceMotion\s*\)/);
    expect(body).toMatch(/<MotionTag\b/);
    expect(body).toMatch(/reveal-fx/);
  });

  it("Item(...) renders unconditionally via MotionTag with reveal-fx (no reduceMotion branch)", () => {
    const body = bodyAfter("function Item(");
    expect(body).not.toMatch(/if\s*\(\s*reduceMotion\s*\)/);
    expect(body).toMatch(/<MotionTag\b/);
    expect(body).toMatch(/reveal-fx/);
  });

  it("reduceMotion only varies the transition duration on both paths (never the tree shape)", () => {
    const revealBody = bodyAfter("export default function Reveal(");
    const itemBody = bodyAfter("function Item(");
    expect(revealBody + itemBody).toMatch(/reduceMotion\s*\?\s*(?:0|\{\s*duration:\s*0\s*\})/);
  });
});

describe("global.css ships the .reveal-fx visibility guard", () => {
  // jsdom never loads global.css, and rendering the component here isn't
  // viable (see the file docblock — dual React copies across toolchains),
  // so pin the CSS rule's existence directly against the source text.
  const css = readFileSync(
    path.resolve(process.cwd(), "portfolio-scaffold/src/styles/global.css"),
    "utf-8",
  );

  it("forces .reveal-fx to full, static visibility under prefers-reduced-motion", () => {
    const mediaIndex = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(
      mediaIndex,
      "no reduced-motion @media block found in global.css",
    ).toBeGreaterThan(-1);

    const ruleIndex = css.indexOf(".reveal-fx", mediaIndex);
    expect(
      ruleIndex,
      ".reveal-fx rule not found after the reduced-motion @media query",
    ).toBeGreaterThan(mediaIndex);

    // Pull just the .reveal-fx rule body (up to its closing brace).
    const bodyStart = css.indexOf("{", ruleIndex);
    const bodyEnd = css.indexOf("}", bodyStart);
    const rule = css.slice(bodyStart, bodyEnd);

    expect(rule).toMatch(/opacity:\s*1\s*!important/);
    expect(rule).toMatch(/transform:\s*none\s*!important/);
  });
});
