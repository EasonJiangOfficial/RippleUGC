/**
 * Repo-wide guard: no ULTRA *tier surface* may exist.
 *
 * The ULTRA plan tier, the Ultra editor pool, and every `/api/ultra` +
 * `/api/admin/ultra` route were removed in #1376. That removal was INCOMPLETE
 * and left behind the dangerous class this guard exists to prevent: a surface
 * that references something which no longer exists, and therefore fails
 * SILENTLY instead of loudly.
 *
 *   - Three admin cards kept `fetch("/api/admin/ultra/...")` against routes
 *     #1376 deleted. They render, spin, and set an error state nobody reads —
 *     they do not crash, so nobody noticed.
 *   - `ADMIN_TABS` kept the "ultra-managed" slug, so `/admin?tab=ultra-managed`
 *     validated as a real tab and then rendered nothing at all.
 *   - `middleware.ts` kept allowlist matchers for `/api/ultra/va-invites/*`,
 *     routes that no longer exist.
 *
 * This is deliberately scoped to TIER SURFACES, not the word "ultra". Historical
 * design-doc references in code comments (`ultra-workflow-v2.md §3`) and the
 * live `Post.ultraScriptDroppedAt` DB column are NOT tier surfaces — the managed
 * VA/warmup runtime they belong to is still shipping, and renaming a live
 * Prisma column is a migration, not a copy sweep. Guarding the word itself would
 * make this test impossible to keep green and it would be deleted within a week.
 *
 * Static-source guard, matching the repo convention
 * (app/__tests__/landing-no-ultra-tier.test.ts,
 *  app/__tests__/pricing-surfaces-no-ultra-tier.test.ts).
 *
 * Paths resolve from `import.meta.url`, never `process.cwd()`, so the guard
 * audits the tree it actually lives in even under a cross-worktree run.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Source roots that can hold a live user- or admin-facing surface. */
const SCAN_ROOTS = ["app", "components", "lib", "worker", "scripts"];

/** Single files worth scanning that live at the repo root. */
const SCAN_FILES = ["middleware.ts"];

const SOURCE_EXT = /\.(ts|tsx)$/;

/** Tests, fixtures and generated output are not product surfaces. */
function isProductSource(path: string): boolean {
  if (!SOURCE_EXT.test(path)) return false;
  if (path.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.tsx?$/.test(path)) return false;
  if (path.includes("/node_modules/")) return false;
  return true;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (isProductSource(full)) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles: readonly string[] = [
  ...SCAN_ROOTS.flatMap((root) => walk(join(REPO_ROOT, root))),
  ...SCAN_FILES.map((f) => join(REPO_ROOT, f)).filter((f) => existsSync(f)),
];

interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** Collect every line matching `pattern` across the scanned product source. */
function scan(pattern: RegExp): Hit[] {
  const hits: Hit[] = [];
  for (const file of sourceFiles) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((text, i) => {
      // `pattern` is used with .test() repeatedly — keep it stateless.
      if (new RegExp(pattern.source, pattern.flags.replace("g", "")).test(text)) {
        hits.push({ file: relative(REPO_ROOT, file), line: i + 1, text: text.trim() });
      }
    });
  }
  return hits;
}

function format(hits: readonly Hit[]): string {
  return hits.map((h) => `  ${h.file}:${h.line}  ${h.text.slice(0, 140)}`).join("\n");
}

describe("no ULTRA tier surface survives (#1376 removal, completed)", () => {
  it("scans a non-empty set of product source files", () => {
    // If the walker silently finds nothing, every assertion below passes
    // vacuously and the guard is worthless. Fail loudly instead.
    expect(sourceFiles.length).toBeGreaterThan(200);
  });

  it("no source file references a deleted /api/ultra or /api/admin/ultra route", () => {
    // #1376 deleted every route under these prefixes. A surviving reference is
    // a guaranteed 404 at runtime — the silent-failure class described above.
    const hits = scan(/["'`\/]api\/(admin\/)?ultra(-lead)?[\/"'`]/);
    expect(
      hits,
      `Reference(s) to routes deleted in #1376:\n${format(hits)}`,
    ).toEqual([]);
  });

  it("no middleware matcher guards an /api/ultra path", () => {
    const middleware = join(REPO_ROOT, "middleware.ts");
    const source = existsSync(middleware) ? readFileSync(middleware, "utf8") : "";
    expect(source).not.toMatch(/api\\?\/ultra/);
  });

  it("the admin tab allowlist has no ultra tab", () => {
    // A slug in ADMIN_TABS validates as a real tab. With AdminUltraTab deleted,
    // `/admin?tab=ultra-managed` resolved as valid and rendered nothing.
    const tabs = readFileSync(join(REPO_ROOT, "lib/admin/admin-tabs.ts"), "utf8");
    expect(tabs).not.toMatch(/ultra/i);
  });

  it("no ULTRA plan tier literal survives — the Plan enum is FREE PRO MAX ADMIN", () => {
    const hits = scan(/["'`]ULTRA["'`]/);
    expect(
      hits,
      `ULTRA is not a member of enum Plan. Comparing against it is a dead gate:\n${format(hits)}`,
    ).toEqual([]);
  });

  it("no user-facing copy prop renders the word Ultra", () => {
    // Rendered copy only: eyebrow/title/label/heading/placeholder/aria-label.
    // Code comments mentioning the historical Ultra plan docs are allowed.
    const hits = scan(
      /(eyebrow|title|label|heading|placeholder|description|message|ariaLabel|aria-label)\s*=\s*["'`][^"'`]*ultra/i,
    );
    expect(
      hits,
      `User-facing copy still says "Ultra":\n${format(hits)}`,
    ).toEqual([]);
  });

  it("the Plan enum in the Prisma schema has no ULTRA member", () => {
    const schema = readFileSync(join(REPO_ROOT, "prisma/schema.prisma"), "utf8");
    const planEnum = /enum Plan \{([^}]*)\}/.exec(schema)?.[1] ?? "";
    expect(planEnum.trim().length).toBeGreaterThan(0);
    expect(planEnum).not.toMatch(/ULTRA/);
  });
});
