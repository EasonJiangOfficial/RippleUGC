/**
 * `--accent` IS A SURFACE TOKEN. IT IS NOT A TEXT COLOUR.
 *
 * ═══ THE BUG THIS EXISTS TO STOP ═══════════════════════════════════════════
 * `app/globals.css:29` defines `--accent: var(--surface-hover)` — the colour a
 * row goes when you hover it. `--surface-hover` is `#eaeaed` in the light theme
 * and `rgba(255,255,255,0.10)` in dark. Both are, by construction, *almost
 * exactly the surface the element sits on*. That is correct and useful as a
 * BACKGROUND (especially as a low-alpha wash like `bg-[var(--accent)]/15`), and
 * catastrophic as a FOREGROUND:
 *
 *   · `text-[var(--accent)]`                 → text the colour of its own
 *                                              background. Invisible in BOTH
 *                                              themes.
 *   · `bg-[var(--accent)]` + `text-white`    → white on `#eaeaed` in light —
 *                                              about 1.2:1. Invisible in light.
 *
 * Neither is a hypothetical. Both shipped, in the same file, to production.
 * `components/editor/EditorQueueView.tsx` used `text-[var(--accent)]` twice —
 * on the rugc-code badge and on the "Reference video" link — and paired a solid
 * `bg-[var(--accent)]` with `text-white` on the row's PRIMARY action, which made
 * "Claim this edit" unreadable in light mode for as long as /editor/queue has
 * existed, because that page had no visual capture surface at all until now.
 *
 * The mistake is easy to make precisely because `--accent` READS like an accent
 * colour — the word means "the colour you highlight things with" everywhere
 * except in this design system, where shadcn's naming convention won. So a
 * reviewer's eye does not catch it and a type checker cannot. Hence a test.
 *
 * ═══ WHAT IS CHECKED, AND WHAT IS DELIBERATELY NOT ═════════════════════════
 * Scanned: every `.ts`/`.tsx` under `app/` and `components/`.
 *
 * Comments are STRIPPED before scanning. That is not a loophole — it is what
 * makes the guard usable: the fixed file carries long explanatory comments
 * that quote the forbidden idiom verbatim so the next reader understands why it
 * is forbidden. A guard that forbade *discussing* the bug would force those
 * explanations to be deleted, which is precisely how the knowledge was lost the
 * first time.
 *
 * NOT checked: `bg-[var(--accent)]/<alpha>`. A low-alpha accent wash is the
 * INTENDED use and is still live on the rugc-code badge.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

const ROOTS = ["app", "components"] as const;
const REPO_ROOT = path.join(__dirname, "..", "..");

/** Strip `//`-to-EOL and `/* … *\/` so prose about the bug is not a violation. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * THIS FILE IS EXCLUDED FROM ITS OWN SCAN.
 *
 * Not a convenience: the forbidden idioms appear here as string literals and a
 * regex (`.includes("text-[var(--accent)]")`, `/bg-\[var\(--accent\)\]/`) and
 * they cannot be comment-stripped, because they are the executable matcher. A
 * guard that flags itself is a guard that is always red, which is a guard
 * everyone learns to ignore.
 */
const SELF = path.join(REPO_ROOT, "app", "__tests__", path.basename(__filename));

const FILES = ROOTS.flatMap((root) =>
  collectSourceFiles(path.join(REPO_ROOT, root)),
).filter((file) => file !== SELF);

describe("`--accent` is a surface token, never a foreground", () => {
  it("scans a non-trivial number of files (the walker itself is not broken)", () => {
    // Without this, a bug in the walker would make every assertion below pass
    // vacuously — a green guard that guards nothing is worse than no guard.
    // `app/` + `components/` held 2009 `.ts`/`.tsx` files when this landed; the
    // floor is set well below that so the guard survives ordinary deletions but
    // still fails loudly if the walker ever stops descending.
    expect(FILES.length).toBeGreaterThan(1000);
  });

  it("no file paints TEXT with `text-[var(--accent)]`", () => {
    const offenders = FILES.filter((file) =>
      stripComments(readFileSync(file, "utf8")).includes(
        "text-[var(--accent)]",
      ),
    ).map((file) => path.relative(REPO_ROOT, file));

    expect(
      offenders,
      "`--accent` resolves to `--surface-hover`, so this paints text the colour of its own background. Use `--color-primary` for links/labels, or `--foreground` for body text.",
    ).toEqual([]);
  });

  it("no file pairs a SOLID `bg-[var(--accent)]` with white text", () => {
    // Solid = not followed by a Tailwind alpha suffix. `bg-[var(--accent)]/15`
    // is the intended wash and is explicitly allowed.
    const SOLID_ACCENT_BG = /bg-\[var\(--accent\)\](?!\/)/;

    const offenders = FILES.filter((file) => {
      const src = stripComments(readFileSync(file, "utf8"));
      return SOLID_ACCENT_BG.test(src) && src.includes("text-white");
    }).map((file) => path.relative(REPO_ROOT, file));

    expect(
      offenders,
      "A solid `--accent` background is `#eaeaed` in the light theme; white text on it is ~1.2:1. Use `bg-[var(--color-primary)]` for a primary action.",
    ).toEqual([]);
  });
});
