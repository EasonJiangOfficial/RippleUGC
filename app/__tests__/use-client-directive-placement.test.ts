/**
 * `"use client"` / `"use server"` must be the FIRST thing in the file.
 *
 * This guard exists because of a real escape. During the spinner→ripple
 * migration (#1179) a bulk import-fixer inserted
 * `import { RippleLoader } from "@/components/shadcn/ripple-loader";` at the
 * very TOP of `components/posts/TikTokPostSettings.tsx` — above the file's
 * leading JSDoc block, and therefore above its `"use client"` directive.
 * Turbopack rejects that outright:
 *
 *     `use client` must be placed before other expressions
 *
 * The important part is what did NOT catch it. `tsc --noEmit` does not check
 * directive placement (a directive is a plain string expression as far as the
 * type checker cares), and no unit test imports every module for its side
 * effects, so `vitest run` was green too. Both halves of the local gate
 * passed and the failure only appeared in Vercel's build — i.e. after push,
 * one deploy round-trip later.
 *
 * That matters more than usual here: GitHub Actions is `workflow_dispatch`-only
 * for this repo, so `tsc` + `vitest` on a developer machine ARE the gate. A
 * whole class of build-breaking error that neither half can see is worth one
 * cheap source scan.
 *
 * The rule Turbopack enforces, and the rule asserted here: only comments and
 * whitespace may precede the directive. A leading JSDoc block is fine — an
 * `import`, `const`, or any other statement is not.
 *
 * Mirrors the source-scan idiom used by `boot-path-ripple-loader.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

/**
 * Only the Next.js-compiled trees. `worker/` runs standalone on Railway and
 * never carries these directives; `scripts/` is tsx-invoked, not bundled.
 */
const SCAN_ROOTS = ["app", "components", "lib", "e2e"] as const;

const DIRECTIVE = /^[ \t]*(['"])use (client|server)\1[ \t]*;?[ \t]*$/m;

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectSourceFiles(full, out);
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strips block comments and line comments so we can ask the only question
 * that matters: is there any real CODE before the directive?
 *
 * Deliberately naive about strings containing comment-like text — anything
 * before a leading directive is a comment or it is a violation, so there is
 * no string literal to protect at that point in the file.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

describe('"use client" / "use server" directive placement', () => {
  const files = SCAN_ROOTS.flatMap((root) => collectSourceFiles(root));

  it("scans a non-trivial number of source files", () => {
    // Guards the guard: a broken walker silently scanning nothing would make
    // every assertion below vacuously pass.
    expect(files.length).toBeGreaterThan(500);
  });

  it("finds files that actually carry a directive", () => {
    const withDirective = files.filter((f) =>
      DIRECTIVE.test(readFileSync(f, "utf-8")),
    );
    expect(withDirective.length).toBeGreaterThan(100);
  });

  it("has nothing but comments and whitespace before the directive", () => {
    const violations: string[] = [];

    for (const file of files) {
      const source = readFileSync(file, "utf-8");
      const match = DIRECTIVE.exec(source);
      if (!match) continue;

      const before = stripComments(source.slice(0, match.index));
      if (before.trim().length > 0) {
        const offending =
          before
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)[0] ?? "(unknown)";
        violations.push(`${file} — first offending line: ${offending}`);
      }
    }

    expect(
      violations,
      `Turbopack requires "use client"/"use server" to precede all other ` +
        `expressions. Move the directive to the top of these files (a leading ` +
        `comment block above it is fine):\n${violations.join("\n")}`,
    ).toEqual([]);
  });
});
