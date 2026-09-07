/**
 * A theme class scoped to a <div> must re-assert `color`, or a native
 * <select> paints invisible text.
 *
 * ═══ THE BUG (found 2026-09-02) ═════════════════════════════════════════════
 * `/review/harness/boosted-partner-tiktok-settings?theme=dark`, the "Who can
 * view this video" dropdown: the selected value MEASURED
 * rgb(8, 9, 10) on rgb(8, 9, 10) — 1.00:1. Not dim. Gone.
 *
 * The chain, and none of the links is select-specific:
 *   1. `body { color: var(--foreground) }` resolves ONCE, against whichever
 *      theme sits on <html>. The result is a COMPUTED COLOUR, not a var
 *      reference, and that colour inherits down the whole tree.
 *   2. A review harness puts `.dark` on a <div>, not on <html>. The div
 *      redefines the TOKENS, but `color` is not a token — the light-theme
 *      colour body already computed keeps inheriting straight through it.
 *   3. Tailwind preflight gives form controls `color: inherit`, and this
 *      repo's native selects are `bg-transparent` with no text colour
 *      (components/posts/TikTokPostSettings.tsx, EditingJobsList.tsx, and
 *      ~85 other files). So the control takes the WRONG theme's text and
 *      paints it on the RIGHT theme's ground.
 *
 * This is the same class of bug as `--card` in the globals.css header
 * comment, one level up: there a var() froze inside a custom property, here
 * a var() froze inside `color`. Production never showed either, because the
 * ThemeProvider (lib/theme-context.tsx) puts the class on <html>.
 *
 * ═══ WHY A SHARED RULE AND NOT A CLASS ON EACH SELECT ══════════════════════
 * The selects were the SYMPTOM. Anything with no colour class of its own had
 * the same defect inside a scoped theme, so patching ~87 call sites would
 * have left every future one broken and every existing dark harness
 * screenshot subtly wrong. One rule fixes them all.
 *
 * ═══ WHAT THIS TEST ASSERTS ════════════════════════════════════════════════
 * Both halves of the fix, because they cover different surfaces:
 *   - `color` on the scoped theme selectors — the CLOSED control, which we
 *     paint.
 *   - `color-scheme` in each palette block — the OPTION POPUP, which the
 *     OS/UA paints outside our stylesheet and which no `color` rule reaches.
 * Plus the resulting ratio, re-derived from globals.css, so darkening
 * --foreground or lightening --background later still has to clear AA.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CSS = readFileSync(join(__dirname, "..", "..", "app", "globals.css"), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const BARE = stripComments(CSS);

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const body = stripComments(CSS.slice(i, CSS.indexOf("\n  }", i)));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

type RGB = readonly [number, number, number];

function parseHex(raw: string): RGB {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(raw.trim());
  if (!m) throw new Error(`not an opaque hex value: ${raw}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Body text. AA is 4.5:1, not the 3:1 large-text bar. */
const AA_TEXT_FLOOR = 4.5;

const THEMES = [
  ["Day", block("  :root,\n  .light {")],
  ["Night", block("  .dark {")],
] as const;

describe("a theme class scoped to a <div> re-asserts its text colour", () => {
  it("globals.css declares `color` on the .light/.dark scope selectors", () => {
    // Zero-specificity `:where()` is load-bearing: it must lose to every
    // `text-*` utility and component rule, and only replace the colour a
    // scoped subtree would otherwise INHERIT from the root theme's body.
    const rule = /:where\(\s*\.light\s*,\s*\.dark\s*\)\s*\{[^}]*?\bcolor:\s*var\(--foreground\)/;
    expect(
      rule.test(BARE),
      "Removing this rule makes every uncoloured element inside a scoped " +
        "`.dark` div (every review harness) paint LIGHT-theme text on a dark " +
        "ground. A native <select> measured 1.00:1 that way.",
    ).toBe(true);
  });

  for (const [name, theme] of THEMES) {
    it(`${name}: --foreground on --background clears ${AA_TEXT_FLOOR}:1`, () => {
      const fg = parseHex(theme["--foreground"]);
      const bg = parseHex(theme["--background"]);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
    });

    it(`${name}: --foreground on --surface clears ${AA_TEXT_FLOOR}:1`, () => {
      // The selects that carry no background of their own sit on a card
      // (rung 1) at least as often as on the page canvas.
      const fg = parseHex(theme["--foreground"]);
      const surface = parseHex(theme["--surface"]);
      expect(contrast(fg, surface)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
    });

    it(`${name}: declares color-scheme, so the OS paints the <option> popup to match`, () => {
      // No `color` rule of ours reaches the popup: the UA draws it. Losing
      // this leaves a dark page opening a white option list.
      const want = name === "Night" ? "dark" : "light";
      const start = CSS.indexOf(name === "Night" ? "  .dark {" : "  :root,\n  .light {");
      const body = stripComments(CSS.slice(start, CSS.indexOf("\n  }", start)));
      expect(body).toMatch(new RegExp(`color-scheme:\\s*${want}\\s*;`));
    });
  }
});
