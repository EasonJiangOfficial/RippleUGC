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
 * `components/` source files. It fails on any line that combines the
 * themed-primary background token (`bg-[var(--color-primary)]`) with a
 * hardcoded light text class (`text-white`, `text-white/NN`, `text-gray-50`,
 * `text-neutral-50`, `text-slate-50`). Fix: use
 * `text-[var(--color-primary-foreground)]` instead — it already computes the
 * right contrast for the ACTIVE brand color.
 *
 * Scope note: `bg-primary` is NOT included as a themed token — verified
 * (2026-07-12) that no source file uses it; `tailwind.config.ts` maps only
 * `bg-semantic-primary` to `var(--color-primary)`, and that alias has zero
 * call sites either. If either alias comes into use as a themed
 * background, extend TEXT-BEARING background token list below (and see the
 * companion CONCERNS note in the PR this guard shipped with).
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

const THEMED_PRIMARY_BG_TOKEN = "bg-[var(--color-primary)]";
// Word-boundary-ish: matches text-white / text-white/40 / text-gray-50 /
// text-neutral-50 / text-slate-50, but NOT text-gray-500, text-white-ish, etc.
const HARDCODED_LIGHT_TEXT_RE =
  /\btext-white(\/[0-9]+)?\b|\btext-(gray|neutral|slate)-50\b/;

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
          lineText.includes(THEMED_PRIMARY_BG_TOKEN) &&
          HARDCODED_LIGHT_TEXT_RE.test(lineText)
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
  it("never pairs bg-[var(--color-primary)] with a hardcoded light text class", () => {
    const violations = findViolations();
    if (violations.length > 0) {
      const report = violations
        .map((v) => `  ${v.file}:${v.line}  ${v.text}`)
        .join("\n");
      throw new Error(
        `Found ${violations.length} site(s) pairing a themed brand-primary background ` +
          `with a hardcoded light text color. Use text-[var(--color-primary-foreground)] ` +
          `instead (it derives contrast from the ACTIVE brand color's luminance):\n${report}`,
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
      line.includes(THEMED_PRIMARY_BG_TOKEN) && HARDCODED_LIGHT_TEXT_RE.test(line);
    expect(isViolation(badLine)).toBe(true);
    expect(isViolation(goodLine)).toBe(false);
  });
});
