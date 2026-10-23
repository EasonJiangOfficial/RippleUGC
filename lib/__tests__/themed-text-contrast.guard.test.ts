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
import { join, relative, sep } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SCAN_DIRS = ["app", "components"];
const EXCLUDED_DIR_SEGMENTS = new Set(["node_modules", "portfolio-scaffold", "__tests__"]);
const SOURCE_EXTENSIONS = [".tsx", ".ts"];

// Any token that marks a line's background as themed off --color-primary —
// either the raw Tailwind arbitrary value, or a CSS class (globals.css) that
// derives its background the same way. See file-header comment for why
// `glass-button-primary` had to be added alongside the literal string.
//
// WIDENED (2026-08, the severity-1 contrast sweep). The list used to hold only
// the two --color-primary entries, and EVERY dark-mode finding of that sweep
// sat in the gap: --color-success, --color-warning and --color-danger flip to
// LIGHT hues in Night (#3FCFA4 / #E2C14B / #F26D7E), so a solid button painted
// with one and labelled `text-white` measures 1.97:1 / 1.76:1 / 2.89:1 there.
// Those were the escrow two-admin "Approve" gate, "Confirm & post" (an
// irreversible ledger write), "Confirm repayment", "Confirm freeze", the
// brand-merge "Absorb", and the admin niche chips — every one an irreversible
// or destructive action whose label a human could not read. The fix for all of
// them is the theme-STABLE fill/label pair (`--success-fill` +
// `--success-fill-label`, and the warning/danger siblings), which is the same
// construction `--danger-fill` / `--danger-fill-label` already shipped.
//
// `--color-primary-hover` is here for the same reason: it is the hover partner
// of the flipping --color-primary, and it lifts to #96ABFF in Night.
const THEMED_PRIMARY_BG_TOKENS = [
  "bg-[var(--color-primary)]",
  "glass-button-primary",
  "bg-[var(--color-primary-hover)]",
  "bg-[var(--color-success)]",
  "bg-[var(--color-warning)]",
  "bg-[var(--color-danger)]",
];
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

/**
 * Known offenders this sweep did NOT fix, each with the reason. `file:line` is
 * too brittle (any edit above shifts it), so entries are `file` + a distinctive
 * SUBSTRING of the offending line.
 *
 * ── THE LIST IS A CEILING, NEVER A FLOOR ────────────────────────────────────
 * An entry may be REMOVED when the site is fixed; one may never be ADDED to
 * make a red test green. A new offender is a bug in the new code. The stale
 * check below enforces the ratchet: the moment a site stops offending, its
 * entry must go or the suite fails.
 */
const KNOWN_UNFIXED: ReadonlyArray<{ file: string; match: string; why: string }> = [
  // TODO(contrast): the label is `text-white` on `--accent-fill` (Klein, dark
  // in BOTH themes — correct), but the HOVER swaps in `--color-primary-hover`,
  // which lifts to #96ABFF in Night. Owner-facing symptom: in dark mode, every
  // ⬅️ FIXED AND REMOVED, 2026-09-03 (landing design audit, C4). The entry
  // read: "the primary CTA on the marketing page — 'Get Started', the pricing
  // card's buy button, the contact submit — loses its label the moment the
  // pointer touches it (2.19:1 on hover). Needs an `--accent-fill-hover`
  // token, which does not exist yet."
  //
  // The token it was waiting for is not the one it needed. `--accent-fill`
  // (#0a66ed) is the PRODUCT's blue, and the audit's C4 took it off the
  // landing page entirely: DESIGN.md § Colour gives the landing exactly one
  // statement colour, `--landing-blue`, and four different blues were on the
  // page. So the rest state moved to `--landing-blue` and the hover to the new
  // `--landing-blue-hover` (#00248A) — a value step on the same hue, not a
  // hue change. White on it measures 12.4:1, against the 2.19:1 this entry
  // was recording. The defect is gone rather than re-homed.
  //
  // ⚠️ THE SECOND ENTRY BELOW IS STILL REAL. Same missing pairing, different
  // file, and `components/pricing/EarningsFlow.tsx` is a landing surface too —
  // it is next on the same audit (C3, the quiz's ground) and this entry comes
  // out when that lands, not before.
  // TODO(contrast): same defect, and this one is that flow's ONLY forward CTA —
  // owner-facing symptom: in dark mode the earnings-calculator's single "next"
  // button goes blank on hover, so a creator hovering it sees an empty blue
  // slab. Same missing token; file is outside this sweep's ownership.
  { file: "components/pricing/EarningsFlow.tsx", match: "hover:bg-[var(--color-primary-hover)]", why: "accent-fill hover pairing; needs --accent-fill-hover" },
];

/**
 * Blank out comments while PRESERVING line count, so a docblock that names a
 * banned class is documentation rather than a violation.
 *
 * ⚠️ This guard shipped without it and immediately punished a comment that was
 * explaining the very rule it enforces — the same bug the sibling guard
 * (`__tests__/design/no-hardcoded-palette.test.ts`) records having shipped, and
 * for the same reason. A class name lives in a JSX attribute, never in a
 * comment, so blanking comments cannot hide a real offender.
 */
function stripComments(lines: string[]): string[] {
  let inBlock = false;
  return lines.map((raw) => {
    let out = "";
    let i = 0;
    while (i < raw.length) {
      if (inBlock) {
        const end = raw.indexOf("*/", i);
        if (end === -1) return out;
        inBlock = false;
        i = end + 2;
        continue;
      }
      const block = raw.indexOf("/*", i);
      const line = raw.indexOf("//", i);
      if (line !== -1 && (block === -1 || line < block)) {
        out += raw.slice(i, line);
        return out;
      }
      if (block !== -1) {
        out += raw.slice(i, block);
        inBlock = true;
        i = block + 2;
        continue;
      }
      out += raw.slice(i);
      return out;
    }
    return out;
  });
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
      const rel = relative(ROOT, file).split(sep).join("/");
      stripComments(content.split("\n")).forEach((lineText, idx) => {
        if (
          THEMED_PRIMARY_BG_TOKENS.some((token) => lineText.includes(token)) &&
          HARDCODED_TEXT_COLOR_RE.test(lineText)
        ) {
          violations.push({ file: rel, line: idx + 1, text: lineText.trim() });
        }
      });
    }
  }
  return violations;
}

function isKnown(v: Violation): boolean {
  return KNOWN_UNFIXED.some((k) => k.file === v.file && v.text.includes(k.match));
}

describe("themed-text-contrast guard", () => {
  it("never pairs a themed background token with a hardcoded text color", () => {
    const violations = findViolations().filter((v) => !isKnown(v));
    if (violations.length > 0) {
      const report = violations
        .map((v) => `  ${v.file}:${v.line}  ${v.text}`)
        .join("\n");
      throw new Error(
        `Found ${violations.length} site(s) pairing a THEMED background token ` +
          `(${THEMED_PRIMARY_BG_TOKENS.join(", ")}) with a hardcoded text color. ` +
          `Every one of those tokens flips between Day and Night, so a hardcoded ` +
          `label is unreadable in one theme by construction. Use the paired label ` +
          `token instead — text-[var(--color-primary-foreground)] for primary, or ` +
          `the theme-STABLE fill/label pairs --success-fill/--success-fill-label, ` +
          `--warning-fill/--warning-fill-label, --danger-fill/--danger-fill-label ` +
          `for a solid status button:\n${report}`,
      );
    }
    expect(violations).toEqual([]);
  });

  // The one-way ratchet. KNOWN_UNFIXED is a ceiling: the instant a listed site
  // is fixed, its entry must be deleted or this fails. That is what stops the
  // list from quietly becoming a permanent exemption.
  it("every KNOWN_UNFIXED entry still offends (the list can only shrink)", () => {
    const all = findViolations();
    const stale = KNOWN_UNFIXED.filter(
      (k) => !all.some((v) => v.file === k.file && v.text.includes(k.match)),
    ).map((k) => `${k.file}  ${k.match}`);
    expect(stale).toEqual([]);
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
