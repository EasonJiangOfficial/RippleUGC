/**
 * AN OPACITY MODIFIER ON AN ARBITRARY `var()` COMPILES TO NOTHING.
 *
 * ═══ THE BUG THIS EXISTS TO STOP ═══════════════════════════════════════════
 * Tailwind cannot know that an arbitrary value is a colour, so it will not
 * apply a slash-alpha modifier to one. It does not warn and it does not fall
 * back — it emits NO RULE AT ALL. The class name still lands in the element's
 * `class` attribute, so the markup reads exactly as intended and the style is
 * simply absent.
 *
 * That silence is the whole problem. `components/leaderboard/RankedCreatorRows`
 * tinted the viewer's own row with `bg-[var(--primary)]/5` and
 * `getComputedStyle(li).backgroundColor` came back `rgba(0, 0, 0, 0)`: the
 * "this row is you" affordance had never once rendered. Thirty more of these
 * were then found across nineteen files.
 *
 * Measured against this repo's own Tailwind 3.4 binary, not assumed. Given a
 * file containing all of them, the generated stylesheet held rules for exactly
 * two:
 *
 *   bg-[var(--primary)]/5                 ->  no rule
 *   border-[var(--color-primary)]/40      ->  no rule
 *   ring-[var(--color-primary)]/40        ->  no rule
 *   bg-[color:var(--primary)]/5           ->  no rule   (the type hint does
 *                                                        NOT rescue it)
 *   text-[#4AE8C8]/80                     ->  REAL RULE (a hex literal IS
 *                                                        inferable as colour,
 *                                                        so this form is fine
 *                                                        and is not guarded)
 *   bg-[color-mix(in_srgb,var(--primary)_5%,transparent)]
 *                                         ->  REAL RULE
 *
 * ═══ WHAT TO WRITE INSTEAD ════════════════════════════════════════════════
 * Spell the alpha into the value with `color-mix`, which Tailwind passes
 * through untouched:
 *
 *   bg-[var(--color-primary)]/10
 *   -> bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]
 *
 * Tailwind v4's `bg-(--x)/10` shorthand is the other spelling, but this repo is
 * on 3.4 (`package.json`), where it does not exist. `app/globals.css` also
 * offers `.bg-primary-tint` / `.border-primary-tint` for the common 10%/24%
 * cases.
 *
 * ═══ WHY IT SCANS RAW SOURCE ══════════════════════════════════════════════
 * The scan is over source TEXT, deliberately, not over parsed JSX. Half the
 * occurrences fixed here were not literal `className="..."` attributes: they
 * were assembled in template literals, `cn(...)` argument lists and ternary
 * branches. A guard that only walks JSX attributes would have called nineteen
 * broken files clean.
 *
 * Comments are blanked first, because several source files now name the dead
 * form in prose to explain why they no longer use it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { stripComments } from "./strip-comments";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const ROOTS = ["app", "components", "lib"];

/**
 * Every `<utility>-[var(--token)]/<alpha>` — the dead shape, whatever the
 * utility prefix and whatever the variant chain in front of it. `bg-`,
 * `border-`, `ring-`, `text-`, `from-`, `shadow-` and `divide-` were all found
 * in the wild; the prefix is left open rather than enumerated so a utility
 * nobody has used yet is covered the first time somebody reaches for it.
 */
const DEAD_OPACITY_ON_VAR = /[a-z-]+-\[var\(--[a-z0-9-]+\)\]\/\d+/g;

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === "__tests__") {
      continue;
    }
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) collectSourceFiles(full, out);
    else if (/\.(tsx?|jsx?|css)$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * `__tests__` directories are skipped above. Guards quote the forbidden shape
 * as their executable matcher and inside their own prose, and neither can be
 * comment-stripped. A guard that flags itself is always red, which is a guard
 * everyone learns to ignore.
 */
const FILES = ROOTS.flatMap((root) =>
  collectSourceFiles(path.join(REPO_ROOT, root)),
);

describe("Tailwind emits no CSS for an opacity modifier on an arbitrary var()", () => {
  it("scans a non-trivial number of files (the walker itself is not broken)", () => {
    // A green guard that guards nothing is worse than no guard. There were
    // ~2000 matching files when this landed; the floor sits well below that so
    // ordinary deletions do not trip it but a walker that stops descending does.
    expect(FILES.length).toBeGreaterThan(1000);
  });

  it("still sees the class shape it is looking for (the regex is not stale)", () => {
    // Pins the matcher against the exact string that shipped broken, so a
    // future edit to DEAD_OPACITY_ON_VAR cannot quietly make every assertion
    // below vacuous.
    expect('className="bg-[var(--primary)]/5"').toMatch(DEAD_OPACITY_ON_VAR);
    expect("focus-visible:ring-[var(--color-primary)]/40").toMatch(
      DEAD_OPACITY_ON_VAR,
    );
    // The two forms that DO compile must not be flagged.
    expect("text-[#4AE8C8]/80").not.toMatch(DEAD_OPACITY_ON_VAR);
    expect(
      "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]",
    ).not.toMatch(DEAD_OPACITY_ON_VAR);
  });

  it("no source file puts an opacity modifier on an arbitrary var() colour", () => {
    const offenders = FILES.flatMap((file) => {
      const clean = stripComments(readFileSync(file, "utf8"));
      const hits = clean.match(DEAD_OPACITY_ON_VAR) ?? [];
      return hits.map(
        (hit) => `${path.relative(REPO_ROOT, file)}  ${hit}`,
      );
    });

    expect(
      offenders,
      "Tailwind generates NO rule for these, so the colour is silently absent. Respell each as `color-mix`: `bg-[var(--x)]/10` -> `bg-[color-mix(in_srgb,var(--x)_10%,transparent)]`.",
    ).toEqual([]);
  });
});
