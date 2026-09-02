/**
 * The interaction layer of the redesign, pinned.
 *
 * The redesign was written into components/shadcn/button.tsx — 200ms
 * duration-state, focus-visible:ring-ring, no press-scale — and that file
 * reached production through NOTHING: two harness routes and nothing else.
 * What creators actually click is components/ui/Button.tsx, imported by 111
 * files, whose base string still read:
 *
 *   transition-all focus:outline-none focus:ring-2 focus:ring-blue-500/20
 *
 * Three defects in one line: a focus ring that paints under the MOUSE, a
 * hardcoded #3b82f6 (the blue retired in gauntlet round 3) at 20% alpha —
 * a wash, not a ring — and an undurated `transition-all` resolving to
 * Tailwind's 150ms cubic-bezier instead of the language's 200ms ease.
 *
 * Every assertion below is a defect that shipped. None of them broke a
 * single test at the time, which is the whole reason this file exists.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./strip-comments";

const root = process.cwd();
/**
 * Comments are blanked before every assertion below. This is not tidiness —
 * the first draft of this file passed while `reducedMotion="user"` had been
 * deleted from the JSX, because the same string sat in the docblock two lines
 * above it. A guard that a comment can satisfy is not a guard.
 */
const read = (p: string) => stripComments(readFileSync(join(root, p), "utf8"));

const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "design-lab", "harness"]);
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(root, dir))) {
    if (SKIP_DIRS.has(entry)) continue;
    const rel = join(dir, entry);
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else if (/\.tsx?$/.test(entry)) out.push(rel);
  }
  return out;
}
const files = [...walk("components"), ...walk("app")];


const SHARED_BUTTON = read("components/ui/Button.tsx");
const GLOBALS = read("app/globals.css");

/** The one base string 111 call sites inherit. */
function sharedButtonBaseStyles(): string {
  const m = SHARED_BUTTON.match(/const baseStyles\s*=\s*\n?\s*"([^"]+)"/);
  if (!m) throw new Error("components/ui/Button.tsx no longer declares `const baseStyles = \"...\"`");
  return m[1];
}

describe("the shared Button carries the contract, not just the harness one", () => {
  it("rings on focus-visible, never on plain focus", () => {
    const base = sharedButtonBaseStyles();
    // `focus:ring` paints a ring under the mouse cursor on every click.
    expect(base).not.toMatch(/(^|\s)focus:ring/);
    expect(base).toContain("focus-visible:ring-2");
  });

  it("uses the ring token, not a hardcoded palette blue", () => {
    const base = sharedButtonBaseStyles();
    expect(base).toContain("focus-visible:ring-ring");
    expect(base).not.toMatch(/ring-(blue|sky|indigo|red|rose)-\d{3}/);
  });

  it("is offset, so the ring is the detached halo idiom and not a flush edge", () => {
    expect(sharedButtonBaseStyles()).toMatch(/focus-visible:ring-offset-\d/);
  });

  it("transitions at the 200ms state duration, not Tailwind's 150ms default", () => {
    const base = sharedButtonBaseStyles();
    expect(base).toMatch(/\btransition-(all|colors)\b/);
    expect(base).toContain("duration-state");
    expect(base).toContain("ease-state");
  });
});

const LANDING_HELD_BACK = join("app", "LandingClient.tsx");

describe("no focus ring is painted in a hardcoded palette colour", () => {
  // A focus ring is the one place the system has exactly one legal colour.
  // A literal `blue-500` there is by definition the retired blue, since the
  // live accent is #0a66ed and lives behind --color-primary / --ring.
  it("scans a real file set", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("has no `focus*:ring-<palette>-<n>` anywhere in the product", () => {
    const offenders: string[] = [];
    for (const f of files) {
      // `/review/[token]` is the brand's public link page: a standalone,
      // deliberately un-themed surface outside the app shell.
      if (f.includes(join("review", "[token]"))) continue;
      // `app/page.tsx` is the marketing landing page, deliberately HELD BACK
      // at production's version while the owner redesigns it directly. It is
      // pre-redesign code by intent, not by oversight: it uses zero design
      // tokens (339 raw palette classes, 51 hex literals), so it cannot
      // satisfy a contract written for the token layer. The exemption is
      // pinned below so it cannot quietly grow, and it MUST be deleted the
      // moment that page is redesigned.
      if (f === LANDING_HELD_BACK) continue;
      const src = read(f);
      src.split("\n").forEach((line, i) => {
        if (/focus(-visible)?:ring-(blue|sky|indigo|violet|red|rose|emerald|amber)-\d{2,3}/.test(line)) {
          offenders.push(`${f}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("exempts exactly one held-back file, and it still needs the exemption", () => {
    // If this fails because the landing page no longer offends, the redesign
    // has reached it: delete the exemption and this test together.
    const src = read(LANDING_HELD_BACK);
    const offends = src
      .split("\n")
      .some((line) =>
        /focus(-visible)?:ring-(blue|sky|indigo|violet|red|rose|emerald|amber)-\d{2,3}/.test(line),
      );
    expect(offends).toBe(true);
  });
});

describe("press-scale is gone from the legacy buttons", () => {
  // The amendment: spring is for "a small, named set of moments... not on
  // anything a user triggers dozens of times an hour". Every legacy button in
  // the app shrank 5% on press, and not one named character moment existed.
  it(".glass-button and .glass-button-primary do not scale on :active", () => {
    for (const cls of [".glass-button {", ".glass-button-primary {"]) {
      const start = GLOBALS.indexOf(cls);
      expect(start, `${cls} missing from app/globals.css`).toBeGreaterThan(-1);
      const block = GLOBALS.slice(start, GLOBALS.indexOf("}", start));
      expect(block, `${cls} still has a press-scale`).not.toContain("active:scale");
    }
  });
});

describe("focus has a floor, so the browser's own outline is never the answer", () => {
  it("declares color-scheme for both themes", () => {
    // Without it the UA picks light-mode `outline: auto 1px #005fcc` for
    // anything unstyled — an eighth focus idiom that is not even ours.
    expect(GLOBALS).toMatch(/color-scheme:\s*light/);
    expect(GLOBALS).toMatch(/color-scheme:\s*dark/);
  });

  it("paints a zero-specificity :focus-visible halo on operable elements", () => {
    // :where() keeps it at specificity 0 so every already-correct component
    // idiom (sidebar nav, the field edge, the button ring) still wins.
    expect(GLOBALS).toMatch(/:where\([\s\S]*?\):focus-visible\s*\{/);
    const start = GLOBALS.search(/:where\([\s\S]*?\):focus-visible\s*\{/);
    const block = GLOBALS.slice(start, GLOBALS.indexOf("}", start));
    expect(block).toContain("var(--color-primary)");
    // Not an element allow-list: a scrollable div is keyboard-focusable in
    // Chromium with no tabindex and no role, and that case shipped.
    expect(GLOBALS.slice(start, start + 200)).toContain(
      ":not(input, textarea, select, [contenteditable])",
    );
  });
});

describe("focus rings use the ring token, never the link colour", () => {
  // Idiom 3 in the audit: a flush 2px #1350d6 / #4f8ff7 ring on the banner
  // dismiss, the planner tabs and most of the sidebar chrome. --link is the
  // colour of link TEXT; the action accent behind --ring is the only colour a
  // focus ring is allowed to be, and it is the thing that made the count seven.
  it("no component paints a focus ring in var(--link)", () => {
    const offenders = files.filter((f) => /ring-\[var\(--link\)\]/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  // The audit's words about `ring-blue-500/20`: "20% alpha is a wash, not a
  // ring". The same wash was hiding behind a token — 25 controls ringed in
  // `color-mix(--color-primary 40%/60%, transparent)`, which is the identical
  // defect spelled correctly. A ring is the accent at full strength.
  it("no focus ring is a part-transparent mix of the accent", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = read(f);
      src.split("\n").forEach((line, i) => {
        if (/focus-visible:ring-\[color-mix\([^\]]*transparent\)\]/.test(line)) {
          offenders.push(`${f}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe("prefers-reduced-motion reaches framer, not just CSS", () => {
  // The CSS half was always right (--duration-state -> 0ms). The framer half
  // did not exist: 258 product files import framer-motion and with reduce ON
  // the campaign-card delete button still played scale 0.815 -> 1.
  // The behavioural half of this guard — that the value actually reaches a
  // motion consumer through context — lives in overlay-focus-containment.test.tsx.
  it("is mounted at the root, above every route", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toMatch(/<MotionProvider>[\s\S]*<AppLayout/);
  });

  it("the CSS half is still there", () => {
    expect(GLOBALS).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*?--duration-state:\s*0ms/);
  });
});
