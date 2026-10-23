/**
 * EVERY production surface that locks a route must read the EFFECTIVE rule
 * table, not the code constant.
 *
 * The gating table stopped being a module constant and became per-deployment
 * configuration. `navLockStep` / `isNavUnlocked` / `navLockReason` therefore
 * take it as an OPTIONAL third argument, which defaults to the code rules —
 * a deliberate fail-safe so the hundreds of fixtures and harnesses that call
 * the two-argument form keep meaning "today's rules".
 *
 * The cost of that convenience is that a production call site which forgets
 * the argument does not break. It quietly ignores the admin's configuration,
 * so a feature the owner ungated stays locked in the sidebar while the server
 * guard lets it through — a defect nobody would notice until a creator
 * reported it, and then it would be fixed on ONE surface at a time.
 *
 * This is the same shape as the hover-open `isOpen` regression: a predicate
 * changed meaning and four consumers needed updating together. So the
 * enumeration is mechanical here rather than a promise in a comment. Adding a
 * new production consumer without the third argument turns this red.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const SEARCH_DIRS = ["app", "components", "lib", "hooks"];
const LOCK_FNS = ["navLockStep", "isNavUnlocked", "navLockReason"];

/**
 * Where the functions are DEFINED, plus the review/e2e harnesses.
 *
 * The harnesses are visual fixtures that render one hardcoded state to be
 * screenshotted; they have no roadmap to read a table from, and the
 * two-argument form is what they are pinning. They are not surfaces a creator
 * navigates.
 */
const EXEMPT = [
  join("lib", "creator", "onboarding-roadmap-shared.ts"),
  join("app", "review", "harness"),
  join("e2e", "visual"),
];

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === "__tests__" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * The argument text of the call whose opening "(" is at `open`, balancing
 * parentheses, brackets and braces.
 *
 * A non-greedy regex was tried first and it MIS-REPORTED two healthy call
 * sites: it stopped at the first ")" inside a nested arrow function, so it
 * never saw the third argument that followed. A scanner that reports false
 * positives is worse than no scanner, because the fix is to delete it.
 */
function argsOf(src: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * Call sites of the lock readers, with the argument count we can see.
 *
 * Deliberately a source scan and not a type-level trick: making the parameter
 * REQUIRED would be stronger, but it would force an argument through every
 * fixture and harness in the tree and delete the fail-safe default that keeps
 * a half-loaded roadmap from flashing a false lock. This buys the enumeration
 * without paying that.
 */
function lockCallSites(): Array<{ file: string; call: string; hasRules: boolean }> {
  const found: Array<{ file: string; call: string; hasRules: boolean }> = [];
  for (const dir of SEARCH_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      const rel = file.slice(ROOT.length + 1);
      if (EXEMPT.some((e) => rel.startsWith(e))) continue;
      const src = readFileSync(file, "utf8");
      for (const fn of LOCK_FNS) {
        const re = new RegExp(`\\b${fn}\\s*\\(`, "g");
        let m: RegExpExecArray | null;
        while ((m = re.exec(src)) !== null) {
          // Skip imports and doc comments.
          const line = src.slice(0, m.index).split("\n").pop() ?? "";
          if (line.includes("import") || line.trimStart().startsWith("*")) continue;
          const args = argsOf(src, m.index + m[0].length - 1);
          if (args === null) continue;
          found.push({
            file: rel,
            call: `${fn}(${args.replace(/\s+/g, " ").trim()})`,
            // Case-insensitive: the AccountsModal threads it as a prop named
            // `roadmapNavRules`, and a matcher that missed that reported a real
            // call site as broken. A guard that cries wolf gets deleted.
            hasRules: /navrules|\brules\b/i.test(args),
          });
        }
      }
    }
  }
  return found;
}

describe("every production lock reader is given the effective rules", () => {
  const sites = lockCallSites();

  it("finds the call sites at all — a scan that finds nothing proves nothing", () => {
    expect(sites.length).toBeGreaterThanOrEqual(4);
  });

  it("no production call site falls back to the code table by omission", () => {
    const missing = sites.filter((s) => !s.hasRules);
    expect(
      missing.map((s) => `${s.file}: ${s.call}`),
      "Pass the roadmap's `navRules` as the third argument, or add a documented exemption",
    ).toEqual([]);
  });

  it("covers the four surfaces a creator can hit a lock on", () => {
    const files = new Set(sites.map((s) => s.file));
    for (const expected of [
      join("components", "layout", "Sidebar.tsx"),
      join("components", "posts", "AccountsModal.tsx"),
      join("components", "creator", "CreatorToolsHub.tsx"),
      join("lib", "creator", "require-onboarding-nav.ts"),
    ]) {
      expect(files.has(expected), `${expected} no longer reads the nav lock`).toBe(true);
    }
  });
});
