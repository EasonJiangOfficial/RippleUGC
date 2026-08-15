/**
 * Dead-CSS guard — `bg-[var(--x)]/NN` and friends compile to NOTHING.
 *
 * ── THE BUG ───────────────────────────────────────────────────────────────
 * Tailwind's opacity modifier (`/30`, `/[0.06]`) works by decomposing a colour
 * into channels and re-emitting it as `rgb(r g b / alpha)`. It cannot do that
 * to an arbitrary `var()` — the value is opaque to the compiler at build time —
 * so it drops the utility ENTIRELY. No error, no warning, no fallback. The
 * class sits in the markup looking correct forever.
 *
 * Reproduced against this repo's own tailwindcss@3.4.19, all classes present in
 * the content file:
 *
 *   in : bg-[var(--cd)]/30  border-[var(--cd)]/40  text-[var(--cd)]/70
 *        bg-[color:var(--cd)]/30  bg-[var(--cd)]/[0.06]
 *        bg-[color-mix(in_srgb,var(--cd)_30%,transparent)]
 *   out: .bg-\[color-mix\(...\)\] { background-color: color-mix(...) }
 *        — and NOTHING ELSE. Every slash-alpha form emitted zero rules.
 *
 * ── WHAT IT COST ──────────────────────────────────────────────────────────
 * 46 sites across 25 files, three of them load-bearing at the time this guard
 * was written:
 *   · components/sapient/ScanResults.tsx  — the scrubber playhead is a `w-px`
 *     div whose ONLY paint was `bg-[var(--foreground)]/80`, so the playhead had
 *     no colour at all: an invisible control.
 *   · app/posts/create/page.tsx           — the sticky Auto Poster tab bar had
 *     `backdrop-blur-md` and no fill, so campaign cards scrolled straight
 *     through it and both became unreadable.
 *   · components/campaigns/wizard/CreateWizardChrome.tsx — the same, in the
 *     campaign wizard header, dark mode only (its light half is a real palette
 *     class and compiles).
 *
 * ── THE FIX ───────────────────────────────────────────────────────────────
 * `color-mix(in srgb, var(--x) NN%, transparent)`, which ~175 files in this
 * repo already use correctly and which the probe above confirms emits real CSS:
 *
 *   bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)]
 *
 * ── ALLOWLIST IS A CEILING, NEVER A FLOOR ─────────────────────────────────
 * Same one-way ratchet as __tests__/design/no-hardcoded-palette.test.ts. An
 * entry may come OFF; one may never be ADDED to make a red test green, because
 * a new offender is dead CSS by construction — there is no case where a
 * slash-alpha on a `var()` is the right thing to ship. The stale-entry test
 * below deletes the ceiling the moment it stops being true.
 *
 * Modelled on the palette guard, including both of its hard-won guards: a
 * >500-file precondition so the walker can never pass vacuously, and
 * comment-stripping before matching — a docblock naming a banned class (this
 * one does it a dozen times) is documentation, not a violation.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

const SCAN_ROOTS = ["app", "components"];
/**
 * Resolved from process.cwd(), NOT a fixed path relative to this file. Vitest
 * sets cwd to the project root, and this repo is worked in many git worktrees
 * at once — a hardcoded root (or a cross-worktree `--root`) audits the wrong
 * tree and fabricates both passes and failures.
 */
const REPO_ROOT = path.resolve(process.cwd());

/** Every Tailwind utility that takes a colour, so none of them can regress. */
const COLOUR_PROPERTY = [
  "bg", "text", "border", "divide", "ring", "ring-offset", "outline",
  "from", "via", "to", "fill", "stroke", "decoration", "placeholder",
  "accent", "caret", "shadow",
].join("|");

/**
 * `bg-[var(--x)]/30`, `dark:bg-[var(--x)]/80`, `hover:border-[color:var(--x)]/40`,
 * `bg-[var(--x)]/[0.06]`. The `\]\/` is the whole tell: an arbitrary value that
 * closes its bracket and is then given a slash-alpha.
 *
 * `bg-[color-mix(in_srgb,var(--x)_30%,transparent)]` does NOT match — the
 * bracket closes after `transparent)`, not after `var(--x)` — which is exactly
 * the distinction between the form that compiles and the form that does not.
 */
const DEAD_OPACITY = new RegExp(
  `\\b(?:${COLOUR_PROPERTY})-\\[(?:color:)?var\\(--[A-Za-z0-9_-]+\\)\\]\\/(?:\\[[^\\]]+\\]|[0-9.]+)`,
);

/**
 * Files left dead on purpose. Every entry names WHY, because "why" is what
 * tells the next person whether they may delete the entry.
 */
const KNOWN_DEAD = [
  // ── Owned by another agent while this sweep ran ─────────────────────────
  // app/page.tsx was checked out by a parallel unit of the V2.1 work and was
  // explicitly off-limits to this one; editing it would have clobbered
  // in-flight work. FIVE dead sites, all verified by reading the file, none
  // load-bearing (each element still has a compiling paint, so nothing is
  // invisible today):
  //   :1832 :1846 :1903 :1912  `border border-[var(--color-primary)]/40` on a
  //       row that also carries a live `bg-[var(--sel)]` fill — the row is
  //       visible, it just has the default border colour instead of a blue one.
  //   :2233  `bg-[var(--color-primary)]/40` on a 4x0.5px calendar tick in a
  //       decorative landing-page mockup — the tick is invisible, and it is one
  //       of three identical decorative marks.
  // DELETE THIS ENTRY once that lane lands: replace each with
  // `color-mix(in_srgb,var(--color-primary)_40%,transparent)`.
  "app/page.tsx",
];

const EXCLUDED_DIR_SEGMENTS = new Set([
  "node_modules",
  "__tests__",
  ".next",
  ".claude",
]);

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIR_SEGMENTS.has(entry)) continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip comments before matching.
 *
 * ⚠️ WHY THIS EXISTS. The scan matches raw strings against whole-file source,
 * so a docblock saying "`bg-[var(--x)]/30` is dead — use color-mix" counts as a
 * VIOLATION unless comments are removed first. That is backwards: writing the
 * rule down is the behaviour we want, and several files in this repo already
 * carry exactly that note. A sibling guard shipped with this bug and punished
 * the two files explaining the ban they were obeying.
 *
 * Deliberately crude (block + line comments, no string-literal awareness). A
 * class name lives in a JSX/TSX attribute, never inside a comment, so removing
 * comments cannot hide a real offender — only stop a false one.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const allFiles = SCAN_ROOTS.flatMap((root) => listSourceFiles(path.join(REPO_ROOT, root)));

function relPathOf(full: string): string {
  return path.relative(REPO_ROOT, full).split(path.sep).join("/");
}

function offends(full: string): boolean {
  return DEAD_OPACITY.test(codeOnly(readFileSync(full, "utf8")));
}

describe("dead CSS — no opacity modifier on an arbitrary var() colour", () => {
  it("found source files to scan (the walker itself isn't silently empty)", () => {
    expect(allFiles.length).toBeGreaterThan(500);
  });

  it("the regex catches the dead forms and spares the working one", () => {
    // Dead: Tailwind emits no rule for any of these.
    expect(DEAD_OPACITY.test('className="bg-[var(--background)]/70"')).toBe(true);
    expect(DEAD_OPACITY.test('className="dark:bg-[var(--background)]/80"')).toBe(true);
    expect(DEAD_OPACITY.test('className="border-[var(--color-danger)]/30"')).toBe(true);
    expect(DEAD_OPACITY.test('className="text-[var(--color-warning)]/80"')).toBe(true);
    expect(DEAD_OPACITY.test('className="divide-[var(--hairline)]/50"')).toBe(true);
    expect(DEAD_OPACITY.test('className="focus-visible:ring-[var(--color-primary)]/40"')).toBe(true);
    expect(DEAD_OPACITY.test('className="bg-[color:var(--cd)]/30"')).toBe(true);
    expect(DEAD_OPACITY.test('className="bg-[var(--color-danger)]/[0.06]"')).toBe(true);

    // Alive: the idiom that actually compiles, plus ordinary palette alphas.
    expect(DEAD_OPACITY.test('className="bg-[color-mix(in_srgb,var(--background)_70%,transparent)]"')).toBe(false);
    expect(DEAD_OPACITY.test('className="ring-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]"')).toBe(false);
    expect(DEAD_OPACITY.test('className="bg-black/60 dark:bg-white/10"')).toBe(false);
    expect(DEAD_OPACITY.test('className="bg-[var(--surface)] text-[var(--foreground)]"')).toBe(false);
  });

  it("no file applies an opacity modifier to an arbitrary var() colour", () => {
    const offenders = allFiles
      .filter(offends)
      .map(relPathOf)
      .filter((rel) => !KNOWN_DEAD.includes(rel))
      .sort();

    // A failure here means NEW dead CSS. Fix the code — rewrite it as
    // `color-mix(in_srgb,var(--x)_NN%,transparent)`, or delete the class if its
    // effect was never visible. Do NOT add the file to KNOWN_DEAD.
    expect(offenders).toEqual([]);
  });

  it("every allowlist entry still exists and still offends (the list can only shrink)", () => {
    const stale = KNOWN_DEAD.filter((rel) => {
      try {
        return !offends(path.join(REPO_ROOT, rel));
      } catch {
        return true; // file is gone — the entry is stale either way
      }
    }).sort();

    expect(stale).toEqual([]);
  });

  it("the allowlist has no duplicate entries", () => {
    const dupes = KNOWN_DEAD.filter((rel, i) => KNOWN_DEAD.indexOf(rel) !== i);
    expect(dupes).toEqual([]);
  });
});

describe("dead CSS — the three load-bearing sites stay fixed", () => {
  /**
   * The repo-wide scan above would catch a straight revert, but these three had
   * a visible consequence today and each is easy to "tidy" back into the dead
   * form. Naming them says why it matters before the diff lands.
   */
  const FIXED = [
    ["components/sapient/ScanResults.tsx", "the scrubber playhead"],
    ["app/posts/create/page.tsx", "the sticky Auto Poster tab bar"],
    ["components/campaigns/wizard/CreateWizardChrome.tsx", "the sticky wizard header"],
  ] as const;

  it.each(FIXED)("%s paints %s with a color-mix that actually compiles", (rel) => {
    const source = codeOnly(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    expect(source).toMatch(/bg-\[color-mix\(in_srgb,var\(--(background|foreground)\)_\d+%,transparent\)\]/);
  });
});
