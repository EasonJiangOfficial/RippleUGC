/**
 * PERMANENT SENTINEL — `lib/credits/` must be importable by the WORKER.
 *
 * `worker/` runs as a separate Railway process. It is NOT a Next.js runtime, so
 * anything that transitively pulls `next/server`, `next/headers`, `next-auth`
 * or `NextResponse` either crashes it or drags the whole Next runtime into a
 * plain Node process. The worker is the component that OBSERVES a permanent
 * publish failure, so it must be able to call `refundCredits` — which makes this
 * boundary a functional requirement of the spec, not a style preference.
 *
 * The repo already has this disease and it must not spread:
 *   - `worker/index.ts:191` imports `lib/plan.ts`, which pulls next/server +
 *     next-auth;
 *   - all 11 worker entry files import `lib/alerts/wrappers.ts`, which pulls
 *     NextResponse.
 * That is precisely why lib/credits/kill-switch.ts does NOT import
 * `lib/alerts/*` even though lib/escrow/kill-switch.ts does.
 *
 * WHY A TRANSITIVE WALK AND NOT A GREP: the dangerous case is never a direct
 * `import "next/server"` in our own file — it is a one-line import of an
 * innocuous-looking local helper that itself reaches Next three hops down
 * (exactly the lib/plan.ts shape). A source-level grep of lib/credits/*.ts
 * would report clean while the module was unusable from the worker. So this
 * test resolves the real module graph, hop by hop, and fails with the full
 * offending CHAIN.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const CREDITS_DIR = path.join(REPO_ROOT, "lib", "credits");

/** Specifiers that must never appear anywhere in the closure. */
const FORBIDDEN = [/^next$/, /^next\//, /^next-auth$/, /^next-auth\//];

const RESOLVE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"];

function isForbidden(spec: string): boolean {
  return FORBIDDEN.some((re) => re.test(spec));
}

/**
 * Every static/dynamic import specifier in a source file. Comments are stripped
 * first so a mention of `next/server` in a doc comment (this repo's credit
 * modules discuss the boundary at length) can never be mistaken for an import.
 */
function importSpecifiers(src: string): string[] {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
  const out: string[] = [];
  const patterns = [
    /\bimport\s+(?:[\s\S]*?)\bfrom\s*["']([^"']+)["']/g, // import x from "y"
    /\bimport\s*["']([^"']+)["']/g, // bare side-effect import
    /\bexport\s+(?:[\s\S]*?)\bfrom\s*["']([^"']+)["']/g, // re-export
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, // dynamic import()
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g, // require()
    /\bimport\s+type\s+(?:[\s\S]*?)\bfrom\s*["']([^"']+)["']/g,
  ];
  for (const re of patterns) {
    for (const m of code.matchAll(re)) out.push(m[1]);
  }
  return out;
}

/** Resolve a specifier to an on-disk FILE inside the repo, or null if external. */
function resolveInternal(spec: string, fromFile: string): string | null {
  let base: string | null = null;
  if (spec.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), spec);
  } else if (spec.startsWith("@/")) {
    // tsconfig.json: { "paths": { "@/*": ["./*"] } }
    base = path.join(REPO_ROOT, spec.slice(2));
  } else {
    return null; // bare package specifier — external
  }
  for (const ext of ["", ...RESOLVE_EXTS]) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  for (const ext of RESOLVE_EXTS) {
    const candidate = path.join(base, "index" + ext);
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function creditSourceFiles(): string[] {
  return readdirSync(CREDITS_DIR, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => path.join(CREDITS_DIR, e.name));
}

interface Violation {
  chain: string[];
  spec: string;
}

/** BFS the real module graph from every lib/credits source file. */
function walk(): { visited: Set<string>; violations: Violation[]; externals: Set<string> } {
  const roots = creditSourceFiles();
  const visited = new Set<string>();
  const violations: Violation[] = [];
  const externals = new Set<string>();
  const queue: { file: string; chain: string[] }[] = roots.map((f) => ({
    file: f,
    chain: [path.relative(REPO_ROOT, f)],
  }));

  while (queue.length) {
    const { file, chain } = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);

    for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
      if (isForbidden(spec)) {
        violations.push({ chain, spec });
        continue;
      }
      const resolved = resolveInternal(spec, file);
      if (!resolved) {
        externals.add(spec);
        continue;
      }
      if (!visited.has(resolved)) {
        queue.push({ file: resolved, chain: [...chain, path.relative(REPO_ROOT, resolved)] });
      }
    }
  }
  return { visited, violations, externals };
}

describe("lib/credits — worker-safe module boundary (Prisma-only, no Next.js)", () => {
  const { visited, violations, externals } = walk();

  it("has source files to scan (a zero-file walk would make every assertion below vacuous)", () => {
    expect(creditSourceFiles().length).toBeGreaterThan(0);
    // The walk must genuinely traverse INTO other files, not stop at the roots.
    expect(visited.size).toBeGreaterThan(creditSourceFiles().length);
  });

  it("the walker actually resolves @/ and relative imports (self-check on a known-internal file)", () => {
    // If resolveInternal silently returned null for everything, `violations`
    // would always be empty and this suite would prove nothing. Pin the two
    // resolution forms against files that certainly exist.
    const fromFile = path.join(CREDITS_DIR, "ledger.ts");
    expect(resolveInternal("@/lib/prisma", fromFile)).toBe(
      path.join(REPO_ROOT, "lib", "prisma.ts"),
    );
    expect(resolveInternal("./tx", fromFile)).toBe(path.join(CREDITS_DIR, "tx.ts"));
  });

  it("the forbidden matcher is correct (guards the guard)", () => {
    expect(isForbidden("next/server")).toBe(true);
    expect(isForbidden("next")).toBe(true);
    expect(isForbidden("next-auth")).toBe(true);
    expect(isForbidden("next-auth/next")).toBe(true);
    expect(isForbidden("@prisma/client")).toBe(false);
    expect(isForbidden("@/lib/prisma")).toBe(false);
    // Must not false-positive on a package that merely starts with "next".
    expect(isForbidden("nextish-utils")).toBe(false);
  });

  it("pulls in NOTHING from next/* or next-auth, at ANY depth", () => {
    const rendered = violations
      .map((v) => `  ${v.chain.join("\n    -> ")}\n    -> FORBIDDEN import "${v.spec}"`)
      .join("\n\n");
    expect(
      violations,
      violations.length
        ? `lib/credits/ transitively imports Next.js, which breaks the worker:\n\n${rendered}\n\n` +
            `The worker (worker/*) is a plain Node process on Railway. Keep lib/credits Prisma-only — ` +
            `see this file's header and lib/credits/kill-switch.ts.`
        : "",
    ).toEqual([]);
  });

  it("its external dependencies are a small, reviewed, Prisma-only set", () => {
    // A allow-list, so ANY new third-party dependency in this money path has to
    // be added here deliberately rather than sneaking in.
    const allowed = new Set(["@prisma/client"]);
    const unexpected = [...externals].filter((s) => !allowed.has(s));
    expect(unexpected, `unreviewed external imports in the lib/credits closure: ${unexpected.join(", ")}`).toEqual([]);
  });

  it("does not import lib/plan.ts or lib/alerts/wrappers.ts — the two known Next.js carriers", () => {
    const closure = [...visited].map((f) => path.relative(REPO_ROOT, f));
    expect(closure).not.toContain("lib/plan.ts");
    expect(closure).not.toContain("lib/alerts/wrappers.ts");
  });
});
