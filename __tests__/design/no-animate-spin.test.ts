/**
 * `animate-spin` is banned repo-wide — the ripple mark is the loading motif.
 *
 * ═══ WHY THIS GUARD EXISTS ═════════════════════════════════════════════════
 * The ban was real policy and was swept once (every spinner migrated to
 * RippleLoader, the bespoke ripples collapsed to one), but it was never
 * ENFORCED. Convention without a guard decays: a live violation was sitting in
 * components/org/OrgResourcesPage.tsx (`<Loader2 className="h-4 w-4
 * animate-spin" />`) while four other files carried comments correctly stating
 * the ban. The comments outnumbered the code, which is exactly how a
 * grep-based spot check reports "it's fine".
 *
 * Comments are STRIPPED before matching, for two reasons:
 *   1. Those four files legitimately NAME the banned class while explaining
 *      why they don't use it. Matching raw text would fail on prose.
 *   2. It is the repo's standing rule for source guards generally — a palette
 *      sweep already produced false positives by matching docblocks.
 *
 * Note this guard lives under the root `__tests__/` tree, which is OUTSIDE
 * tailwind.config.ts's content globs (./app, ./components), so naming the
 * class here cannot re-emit it into the CSS bundle.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const ROOTS = ["app", "components", "lib", "worker"];
const EXTS = [".ts", ".tsx"];
const BANNED = "animate-" + "spin"; // split so this line is not itself a hit

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules" || name === ".next") continue;
      walk(full, out);
    } else if (
      EXTS.some((e) => name.endsWith(e)) &&
      !name.includes(".test.") &&
      !name.includes(".spec.")
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Block comments (incl. JSX `{/* … *\/}`) and line comments. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const FILES = ROOTS.flatMap((r) => walk(join(process.cwd(), r)));

describe("animate-spin stays banned", () => {
  it("scanned a plausible number of source files (guards the guard)", () => {
    // If a refactor moves the tree and this silently scans nothing, the
    // assertion below would pass vacuously. Fail loudly instead.
    expect(FILES.length).toBeGreaterThan(300);
  });

  it("no live source uses the banned class", () => {
    const offenders = FILES.filter((f) =>
      stripComments(readFileSync(f, "utf8")).includes(BANNED),
    ).map((f) => f.replace(process.cwd() + "/", ""));

    expect(offenders).toEqual([]);
  });

  it("the ripple loader is actually present to replace it", () => {
    // The ban is only reasonable because a replacement exists. If the loader
    // is ever removed, revisit the ban rather than deleting this guard.
    const loader = join(process.cwd(), "components/shadcn/ripple-loader.tsx");
    expect(() => readFileSync(loader, "utf8")).not.toThrow();
  });
});
