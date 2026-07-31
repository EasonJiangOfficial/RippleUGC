/**
 * lib/scheduling/__tests__/import-boundary.test.ts
 *
 * `worker/` runs as a SEPARATE Railway process and imports `lib/scheduling/`.
 * This test is the enforcement for the rule in `../types.ts`: nothing under
 * `lib/scheduling/` may reach `next/*`, `next-auth`, or `react` — directly OR
 * TRANSITIVELY.
 *
 * WHY A STATIC WALK RATHER THAN AN IMPORT SMOKE TEST
 * ──────────────────────────────────────────────────
 * Importing the module and asserting it doesn't throw proves nothing: Next.js
 * modules import fine under vitest's node environment. The failure this guards
 * against is a bundle/runtime shape problem in production, so it has to be
 * checked on the DEPENDENCY GRAPH, which is what this does — it parses the real
 * files on disk and follows every `import` / `export … from` / dynamic
 * `import()` / `require()` through the `@/` alias.
 *
 * The specific trap this layer was built around: `lib/va/warmup-reminder.ts`
 * looked harmless but reached `next/server` AND `next-auth` in one hop via
 * `@/lib/plan`. That is why the VA-warmup tail of the enqueue sequence is
 * injected by the caller (`afterEnqueue`) instead of being imported here.
 *
 * ⚠️ AS OF SPEC Q17 THAT MODULE IS NO LONGER A TRAP. Deleting the ULTRA tier
 * removed its plan lookup — the roster (`VaAssignment`) query was always the
 * stricter gate — and with it the `@/lib/plan` edge, so `warmup-reminder.ts` now
 * walks clean. The `afterEnqueue` INJECTION IS DELIBERATELY LEFT IN PLACE: the
 * boundary is an architectural rule about what this layer may depend on, not a
 * reaction to one module's current import list, and re-coupling them would make
 * a future `@/lib/plan` import in warmup-reminder a production bundle failure
 * instead of a red test. The vacuity canary below therefore moved to a module
 * that still genuinely reaches `@/lib/plan`.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/** Repo root — this file lives at lib/scheduling/__tests__/. */
const ROOT = path.resolve(__dirname, "..", "..", "..");
const LAYER_DIR = path.join(ROOT, "lib", "scheduling");

/** Module specifiers that must never appear in this layer's graph. */
const FORBIDDEN = [
  /^next$/,
  /^next\//,
  /^next-auth($|\/)/,
  /^react$/,
  /^react-dom($|\/)/,
  /^@testing-library\//,
];

/**
 * Modules known to drag Next.js in. Called out by name so a violation names
 * the real culprit instead of only the leaf specifier.
 */
const FORBIDDEN_INTERNAL = [
  "lib/plan.ts",
  "lib/session.ts",
  "lib/auth.ts",
  "lib/alerts/wrappers.ts",
];

const EXT_CANDIDATES = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveSpecifier(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null; // a bare package — handled by the FORBIDDEN check
  for (const ext of EXT_CANDIDATES) {
    const candidate = base + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const SPEC_RE =
  /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g;

interface Violation {
  specifier: string;
  chain: string[];
}

/** Walk the transitive graph from `entry`, collecting forbidden reaches. */
function walk(entry: string): { violations: Violation[]; visited: Set<string> } {
  const visited = new Set<string>();
  const violations: Violation[] = [];

  const visit = (file: string, chain: string[]) => {
    if (visited.has(file)) return;
    visited.add(file);
    const rel = path.relative(ROOT, file);
    const here = [...chain, rel];

    if (chain.length > 0 && FORBIDDEN_INTERNAL.includes(rel)) {
      violations.push({ specifier: rel, chain: here });
      return; // don't descend; the culprit is already named
    }

    const src = fs.readFileSync(file, "utf8");
    SPEC_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SPEC_RE.exec(src)) !== null) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      if (FORBIDDEN.some((re) => re.test(spec))) {
        violations.push({ specifier: spec, chain: here });
        continue;
      }
      const resolved = resolveSpecifier(spec, file);
      if (resolved) visit(resolved, here);
    }
  };

  visit(entry, []);
  return { violations, visited };
}

function layerSourceFiles(): string[] {
  return fs
    .readdirSync(LAYER_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
    .map((f) => path.join(LAYER_DIR, f))
    .sort();
}

function format(violations: Violation[]): string {
  return violations
    .map((v) => `  ${v.specifier}\n    via ${v.chain.join(" -> ")}`)
    .join("\n");
}

describe("lib/scheduling import boundary (worker-safe: Prisma only)", () => {
  it("finds the layer's source files (guards against a vacuous pass)", () => {
    const files = layerSourceFiles().map((f) => path.basename(f));
    // If this layer is ever renamed/moved, fail loudly rather than assert
    // cleanliness over an empty set.
    expect(files.length).toBeGreaterThanOrEqual(5);
    expect(files).toEqual(
      expect.arrayContaining([
        "create.ts",
        "destination.ts",
        "enqueue.ts",
        "hooks.ts",
        "types.ts",
      ]),
    );
  });

  it.each(layerSourceFiles().map((f) => [path.basename(f), f] as const))(
    "%s reaches no next/next-auth/react module, directly or transitively",
    (_name, file) => {
      const { violations, visited } = walk(file);
      expect(
        violations.length,
        violations.length === 0 ? "" : `Forbidden imports:\n${format(violations)}`,
      ).toBe(0);
      // Sanity: the walker actually parsed something.
      expect(visited.size).toBeGreaterThan(0);
    },
  );

  it("the walker is NOT vacuous — it detects the real next/server reach it guards against", () => {
    // lib/plan/creator-trial-grant.ts imports @/lib/plan directly, and
    // @/lib/plan reaches next/server + next-auth. If this stops being detected,
    // the walker has silently stopped working and every assertion above is
    // worthless. (The canary used to be lib/va/warmup-reminder.ts; spec Q17
    // removed that module's plan edge — see this file's docblock.)
    const canary = path.join(ROOT, "lib", "plan", "creator-trial-grant.ts");
    expect(fs.existsSync(canary)).toBe(true);
    const { violations } = walk(canary);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.specifier === "lib/plan.ts")).toBe(true);
  });

  it("Q17 FOLLOW-UP: lib/va/warmup-reminder.ts now walks CLEAN (recorded, not relied on)", () => {
    // Pins the observation above so it is a deliberate, reviewable fact rather
    // than something a reader has to re-derive. This is NOT permission to import
    // the module from this layer — see the docblock.
    const { violations } = walk(path.join(ROOT, "lib", "va", "warmup-reminder.ts"));
    expect(violations).toEqual([]);
  });

  it("the walker resolves the @/ alias (not silently skipping every internal import)", () => {
    const { visited } = walk(path.join(LAYER_DIR, "enqueue.ts"));
    const rels = [...visited].map((f) => path.relative(ROOT, f));
    // enqueue.ts imports @/lib/prisma and @/lib/queue; if the alias were not
    // resolved, the graph would be one file and the "clean" result meaningless.
    expect(rels).toContain("lib/queue.ts");
    expect(rels).toContain("lib/prisma.ts");
    expect(visited.size).toBeGreaterThan(5);
  });
});
