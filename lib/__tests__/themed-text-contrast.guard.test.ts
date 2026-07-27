/**
 * Source-lint guard: a themed brand background must never be paired with a
 * hardcoded light text color.
 *
 * Root cause (owner prod screenshot): `lib/brand-theme.ts` already computes
 * a contrast-safe `--color-primary-foreground` (dark ink on a light/cream
 * brand primary, white on a dark one — see `primaryColorCss()` and its unit
 * tests below). But 68+ call sites across the app hardcoded `text-white` on
 * top of `bg-[var(--color-primary)]`, so a brand/community that picked a
 * light primary color (e.g. cream) shipped unreadable white-on-white text
 * (the "Add course" button in the screenshot).
 *
 * This is a plain fs-read + regex scan (no AST) over `app/` and
 * `components/` source files. It fails on any line that combines a
 * themed-primary background token with a hardcoded light text class
 * (`text-white`, `text-white/NN`, `text-gray-50`, `text-neutral-50`,
 * `text-slate-50`). Fix: use `text-[var(--color-primary-foreground)]`
 * instead — it already computes the right contrast for the ACTIVE brand
 * color.
 *
 * Themed background tokens (`THEMED_PRIMARY_BG_TOKENS`):
 *  - `bg-[var(--color-primary)]` — the raw Tailwind arbitrary-value background.
 *  - `glass-button-primary` — the shared `Button` primary-variant CSS class
 *    (`app/globals.css` `.glass-button-primary`). This one MISSED the first
 *    pass of this guard (2026-07) because it hides the same
 *    `bg-[var(--color-primary)]` behind a class name instead of the literal
 *    arbitrary-value string — `components/ui/Button.tsx`'s primary variant
 *    paired it with a hardcoded `text-white` and shipped white-on-cream
 *    text on every `variant="primary"` button for light-brand-primary orgs
 *    (community report). Any future `glass-button-*` class that derives its
 *    background from `--color-primary` the same way must be added here too.
 *
 * Scope note: `bg-primary` is NOT included as a themed token — verified
 * (2026-07-12) that no source file uses it; `tailwind.config.ts` maps only
 * `bg-semantic-primary` to `var(--color-primary)`, and that alias has zero
 * call sites either. If either alias comes into use as a themed
 * background, extend the token list below (and see the companion CONCERNS
 * note in the PR this guard shipped with).
 *
 * Excludes: `node_modules`, `portfolio-scaffold/` (a separate, unthemed
 * scaffold app — out of scope per the brief), and test files themselves
 * (`__tests__/`, `.test.ts(x)`, `.spec.ts(x)`) — test files legitimately
 * contain the string "text-white" in assertions/comments (e.g. `expect(...).
 * not.toContain("text-white")`), which would otherwise false-positive.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SCAN_DIRS = ["app", "components"];
const EXCLUDED_DIR_SEGMENTS = new Set(["node_modules", "portfolio-scaffold", "__tests__"]);
const SOURCE_EXTENSIONS = [".tsx", ".ts"];

// Any token that marks a line's background as themed off --color-primary —
// either the raw Tailwind arbitrary value, or a CSS class (globals.css) that
// derives its background the same way. See file-header comment for why
// `glass-button-primary` had to be added alongside the literal string.
const THEMED_PRIMARY_BG_TOKENS = ["bg-[var(--color-primary)]", "glass-button-primary"];
// Word-boundary-ish: matches text-white / text-white/40 / text-gray-50 /
// text-neutral-50 / text-slate-50, but NOT text-gray-500, text-white-ish, etc.
// Also flags text-black — a hardcoded dark-ink assumption is just as broken
// on a dark brand primary as text-white is on a light one.
const HARDCODED_TEXT_COLOR_RE =
  /\btext-white(\/[0-9]+)?\b|\btext-black(\/[0-9]+)?\b|\btext-(gray|neutral|slate)-50\b/;

interface Violation {
  file: string;
  line: number;
  text: string;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIR_SEGMENTS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, out);
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.endsWith(ext))) {
      if (entry.endsWith(".test.ts") || entry.endsWith(".test.tsx")) continue;
      if (entry.endsWith(".spec.ts") || entry.endsWith(".spec.tsx")) continue;
      out.push(full);
    }
  }
  return out;
}

function findViolations(): Violation[] {
  const violations: Violation[] = [];
  for (const dir of SCAN_DIRS) {
    const files = walk(join(ROOT, dir));
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      const lines = content.split("\n");
      lines.forEach((lineText, idx) => {
        if (
          THEMED_PRIMARY_BG_TOKENS.some((token) => lineText.includes(token)) &&
          HARDCODED_TEXT_COLOR_RE.test(lineText)
        ) {
          violations.push({
            file: relative(ROOT, file),
            line: idx + 1,
            text: lineText.trim(),
          });
        }
      });
    }
  }
  return violations;
}

describe("themed-text-contrast guard", () => {
  it("never pairs a themed brand-primary background token with a hardcoded text color", () => {
    const violations = findViolations();
    if (violations.length > 0) {
      const report = violations
        .map((v) => `  ${v.file}:${v.line}  ${v.text}`)
        .join("\n");
      throw new Error(
        `Found ${violations.length} site(s) pairing a themed brand-primary background ` +
          `(bg-[var(--color-primary)] or glass-button-primary) with a hardcoded text color. ` +
          `Use text-[var(--color-primary-foreground)] instead (it derives contrast from the ` +
          `ACTIVE brand color's luminance):\n${report}`,
      );
    }
    expect(violations).toEqual([]);
  });

  // Sanity check that the guard's own scanner logic actually works — proves
  // the regex isn't vacuously passing because it never matches anything.
  it("scanner logic: flags a synthetic violation and clears once fixed", () => {
    const badLine = 'className="rounded-lg bg-[var(--color-primary)] px-4 py-2 text-white"';
    const goodLine =
      'className="rounded-lg bg-[var(--color-primary)] px-4 py-2 text-[var(--color-primary-foreground)]"';
    const isViolation = (line: string) =>
      THEMED_PRIMARY_BG_TOKENS.some((token) => line.includes(token)) &&
      HARDCODED_TEXT_COLOR_RE.test(line);
    expect(isViolation(badLine)).toBe(true);
    expect(isViolation(goodLine)).toBe(false);
  });

  // Regression: this is the exact bug that shipped to prod. The class-name
  // token (`glass-button-primary`) hides the themed background behind CSS
  // instead of a literal Tailwind arbitrary value, which is exactly what let
  // Button.tsx's `variant="primary"` slip past the original guard.
  it("scanner logic: flags glass-button-primary + hardcoded text color (the prod bug pattern)", () => {
    const badLine = 'className="glass-button-primary inline-flex px-4 py-2 text-white"';
    const badLineGray = 'className="glass-button-primary inline-flex px-4 py-2 text-gray-50"';
    const badLineBlack = 'className="glass-button-primary inline-flex px-4 py-2 text-black"';
    const goodLine = 'primary: "glass-button-primary font-semibold disabled:opacity-50"';
    const isViolation = (line: string) =>
      THEMED_PRIMARY_BG_TOKENS.some((token) => line.includes(token)) &&
      HARDCODED_TEXT_COLOR_RE.test(line);
    expect(isViolation(badLine)).toBe(true);
    expect(isViolation(badLineGray)).toBe(true);
    expect(isViolation(badLineBlack)).toBe(true);
    expect(isViolation(goodLine)).toBe(false);
  });
});
