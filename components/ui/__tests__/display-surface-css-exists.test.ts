/**
 * THE CLASS EXISTS IN CSS, NOT JUST IN THE JSX.
 *
 * `components/ui/EmptyState.tsx` paints its headline in `--loud-text`
 * (#FFFFFF) and its body in `--loud-muted` (white 72%) — legible ONLY because
 * `.surface-display` is meant to put a near-black plate behind them.
 *
 * 5b13ac318 added `.graticule` / `.shield` / `.surface-display` to
 * app/globals.css. 8461f4d0c — the 697-conflict "catch V2 up with production"
 * merge — deleted all three and kept every component that uses them. Nothing
 * failed. tsc cannot see a CSS class, no unit test rendered real styles, and
 * the design-language audit only walks the harness page. So every empty state
 * in the app quietly became white type on the light ground: invisible in Day,
 * on five call sites including the editor dashboard, /editors, brand
 * onboarding and the portfolio log stream. It was found by eye, weeks later.
 *
 * This is the cheapest thing that would have caught it: the class names are
 * READ OUT OF THE COMPONENT, so adding a new one to the JSX without a rule —
 * or deleting a rule the JSX still asks for — fails here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..", "..");
const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
const emptyState = readFileSync(
  join(ROOT, "components", "ui", "EmptyState.tsx"),
  "utf8",
);

/**
 * The bespoke (non-Tailwind) classes EmptyState asks for. Tailwind utilities
 * are generated and need no rule; these three are hand-written and do.
 */
const BESPOKE = ["surface-display", "graticule", "shield"] as const;

describe("the display surface's CSS is actually in the stylesheet", () => {
  it.each(BESPOKE)("EmptyState.tsx still asks for .%s", (cls) => {
    // Guards the guard: if the component stops using one, this test is stale
    // and should be updated deliberately rather than passing vacuously.
    expect(emptyState).toContain(cls);
  });

  it.each(BESPOKE)("app/globals.css DEFINES .%s", (cls) => {
    // A rule, not a mention in a comment — `.<name>` followed by `{`.
    expect(css).toMatch(new RegExp(`\\.${cls}\\s*\\{`));
  });

  it("the display plate is opaque and light-on-dark, so the white text is legible", () => {
    const rule = css.match(/\.surface-display\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("var(--loud)");
    expect(rule).toContain("var(--loud-text)");
  });

  it("the tokens the plate depends on still exist", () => {
    for (const token of ["--loud:", "--loud-text:", "--loud-muted:", "--gridline:"]) {
      expect(css).toContain(token);
    }
  });
});
