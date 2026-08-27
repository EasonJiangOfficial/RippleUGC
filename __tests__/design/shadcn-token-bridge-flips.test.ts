/**
 * THE SHADCN TOKEN BRIDGE HAS TO EXIST IN BOTH THEMES.
 *
 * `--card: var(--surface)` and its sixteen siblings map shadcn's semantic
 * slots onto this app's tokens. They were declared ONCE, on `:root`, with a
 * comment claiming that was enough because "a custom property's value is
 * substituted at the USE site".
 *
 * It is not. `var()` inside a CUSTOM PROPERTY resolves at computed-value time
 * on the element where the property is DECLARED, and the result inherits. So
 * the `:root` copy froze the LIGHT surface and handed that frozen colour down
 * into every descendant — including a `.dark` subtree. Production hid it
 * because `.dark` lands on `<html>`, which IS `:root`. Scope `.dark` to a
 * `<div>`, as every review harness does, and `<Card>` renders white on a dark
 * ground — which is exactly what was reported on 2026-08-27.
 *
 * The fix repeats the list in a `.light` and a `.dark` rule of their own, after
 * the palette. Duplication is the correct answer here, so the only real risk is
 * DRIFT: someone adds a token to one copy and not the other, and that slot
 * silently stops flipping. This test is that guard — it compares the two lists
 * as sets and names the difference.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");

/**
 * The two scoped copies live in their own rules under a SHADCN-BRIDGE-SCOPED
 * banner, deliberately AFTER the `.dark` palette block. Anchor on the banner
 * COMMENT (not the bare word — the header comment names it too, earlier in the
 * file, and not a bare `.dark {` — the palette owns the first of those).
 */
const BANNER = "/* ── SHADCN-BRIDGE-SCOPED";
const bannerAt = css.indexOf(BANNER);
if (bannerAt === -1) throw new Error("SHADCN-BRIDGE-SCOPED banner missing from globals.css");
const SCOPED = css.slice(bannerAt);

/** Custom properties declared by the first `<selector> {` block after the banner. */
function scopedBlock(selector: string): string[] {
  const open = `  ${selector} {\n`;
  const i = SCOPED.indexOf(open);
  if (i === -1) throw new Error(`scoped bridge block missing: ${selector}`);
  const body = SCOPED.slice(i + open.length);
  const end = body.indexOf("\n  }");
  if (end === -1) throw new Error(`unterminated block: ${selector}`);
  return [...body.slice(0, end).matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]);
}

/**
 * The shadcn slots. Every one is defined FROM a flip-aware token, so every one
 * has to be re-declared per theme scope. `--destructive-foreground` is a
 * literal `#ffffff` and needs no flip, but it lives in the same list and is
 * cheaper to keep in lockstep than to except.
 */
const BRIDGE = [
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--border",
  "--input",
  "--ring",
] as const;

describe("the shadcn token bridge flips with a SCOPED theme", () => {
  const light = scopedBlock(".light");
  const dark = scopedBlock(".dark");

  it("the scoped copies sit AFTER the .dark palette block", () => {
    // Load-bearing twice: same specificity as :root so they must come later to
    // win the cascade, AND the design suites locate the palette with
    // `CSS.indexOf("  .dark {")` — a second `.dark {` before it would hand
    // them a table of var() values instead of colours, which broke six suites
    // the first time this fix was attempted.
    const palette = css.indexOf("  .dark {\n    color-scheme: dark;");
    expect(palette).toBeGreaterThan(-1);
    expect(bannerAt).toBeGreaterThan(palette);
  });

  it.each(BRIDGE)("%s is declared in the light half", (token) => {
    expect(light).toContain(token);
  });

  it.each(BRIDGE)("%s is declared in the .dark half too", (token) => {
    expect(dark).toContain(token);
  });

  it("neither half has a bridge token the other is missing", () => {
    const inLight = new Set(light.filter((t) => (BRIDGE as readonly string[]).includes(t)));
    const inDark = new Set(dark.filter((t) => (BRIDGE as readonly string[]).includes(t)));
    const onlyLight = [...inLight].filter((t) => !inDark.has(t));
    const onlyDark = [...inDark].filter((t) => !inLight.has(t));
    expect(
      { onlyLight, onlyDark },
      "A shadcn slot declared in one theme half and not the other stops flipping " +
        "in any scoped .dark/.light subtree. Add it to both lists in app/globals.css.",
    ).toEqual({ onlyLight: [], onlyDark: [] });
  });

  it("the corrected explanation is in the file, so nobody re-collapses the duplicate", () => {
    // The old comment asserted the opposite mechanism, and that is what made
    // the single :root definition look sufficient. The phrase still appears —
    // but only inside the correction that quotes and refutes it, so assert the
    // refutation rather than the phrase's absence.
    expect(css).toContain("resolves at COMPUTED-VALUE TIME on the element");
    expect(css).toContain("THIS LIST IS REPEATED, PER THEME");
  });
});
