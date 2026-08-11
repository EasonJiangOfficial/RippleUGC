/**
 * App Router page/layout modules may not carry arbitrary named exports.
 *
 * ═══ THE BUG ═══════════════════════════════════════════════════════════════
 * `app/become-editor/page.tsx` shipped `export const BECOME_EDITOR_PATH`. Next
 * generates a per-page type file that asserts the module's export surface is
 * EXACTLY `default` plus its own fixed set, so the extra export failed with:
 *
 *   .next/dev/types/app/become-editor/page.ts(14,13): error TS2344:
 *   Type 'OmitWithTag<typeof import(".../page"), "default" | "config" | ...
 *   | "generateViewport", "">' does not satisfy the constraint
 *   '{ [x: string]: never; }'
 *
 * ═══ WHAT IT ACTUALLY BREAKS — MEASURED, NOT ASSUMED ═══════════════════════
 * ⚠️ IT DOES **NOT** BREAK `next build`. That was the first guess and it is
 * wrong: `npm run build` was run against this exact tree on 2026-08-11 with the
 * violation present and exited **0**. The strict export-surface assertion is
 * emitted only into `.next/dev/types/**`, which `next dev` generates; the
 * build's own `.next/types/**` does not carry it. Seven such exports have been
 * on `main` for months and ship fine.
 *
 * What it breaks is THE LOCAL GATE, nondeterministically — which is worse than
 * a clean failure. `tsconfig.json` includes `.next/dev/types/**\/*.ts`, so
 * `npx tsc --noEmit` sees the assertion **only for pages a dev server happened
 * to compile**. On a cold tree the file does not exist and tsc exits 0; after
 * someone visits the page, the same command exits 1. This defect survived TWO
 * clean full-gate runs for exactly that reason and only surfaced once a dev
 * server was running. A guard that reads SOURCE has no such dependency: it
 * fails identically on every machine, cold or warm.
 *
 * The fix for a NEW violation is never to widen ALLOWED — that list is Next's,
 * not ours. Drop the `export` keyword when nothing else consumes the value
 * (the usual case), or move it into `lib/` and import it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * The names Next itself reserves on a page/layout module. Sourced from the
 * `OmitWithTag<..., "default" | ... | "generateViewport", "">` union that the
 * generated type file builds, plus the route-segment config options.
 */
const ALLOWED = new Set([
  "default",
  "config",
  "generateStaticParams",
  "metadata",
  "generateMetadata",
  "viewport",
  "generateViewport",
  "revalidate",
  "dynamic",
  "dynamicParams",
  "fetchCache",
  "runtime",
  "preferredRegion",
  "maxDuration",
  "experimental_ppr",
  "alt",
  "size",
  "contentType",
]);

/**
 * ─── THE FROZEN BACKLOG ────────────────────────────────────────────────────
 * Violations that predate this guard, all on `main`. Every one of them has real
 * consumers — components and test files import them — so removing the `export`
 * means MOVING the code, which is a refactor of shared surfaces and not
 * something this guard should force in passing.
 *
 * ⚠️ THIS LIST MAY ONLY EVER SHRINK. It is frozen exactly like the ripple-loader
 * consumer allowlist in `boot-path-ripple-loader.test.tsx`: a NEW page may not
 * join it. Fixing one means extracting the value into `lib/` (or a sibling
 * component module) and importing it from both the page and its consumers, then
 * deleting the line here.
 */
const KNOWN = new Set([
  "app/campaigns/[id]/page.tsx:CustomTooltip",
  "app/community/course/page.tsx:announcementsFor",
  "app/community/course/page.tsx:byDisplayOrder",
  "app/community/course/page.tsx:computeReorder",
  "app/community/roadmap/page.tsx:announcementsFor",
  "app/community/roadmap/page.tsx:computeStepReorder",
  "app/community/roadmap/page.tsx:reorderPayload",
  "app/dashboard/portfolio/page.tsx:PortfolioContent",
  // FIXED 2026-08-11: app/enable-creator/page.tsx:resolveEnableStepView moved to
  // ./step-view.ts. Left as a comment so the next person can see the list is
  // meant to shrink, and how.
  "app/finances/page.tsx:CustomTooltip",
]);

const ROOT = process.cwd();

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/**
 * Named exports declared in a module, ignoring `export default` and
 * `export type` / `export interface` (types are erased and never reach the
 * runtime export surface Next checks).
 */
function namedExports(src: string): string[] {
  const body = stripComments(src);
  const found: string[] = [];

  // `export const X`, `export function X`, `export async function X`,
  // `export class X`, `export let/var X`.
  for (const m of body.matchAll(
    /^\s*export\s+(?!default\b|type\b|interface\b)(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    found.push(m[1]);
  }

  // `export { A, B as C }` — the EXPORTED name is what Next sees, so take the
  // alias when there is one.
  for (const m of body.matchAll(/^\s*export\s*\{([^}]*)\}/gm)) {
    for (const clause of m[1].split(",")) {
      const parts = clause.trim().split(/\s+as\s+/);
      const name = (parts[1] ?? parts[0] ?? "").trim();
      if (name && name !== "default" && !clause.trim().startsWith("type ")) {
        found.push(name);
      }
    }
  }

  return found;
}

/** Same fs-walk idiom as lib/community/__tests__/route-inventory.sentinel.test.ts. */
function collectPageModules(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectPageModules(full));
    } else if (entry.name === "page.tsx" || entry.name === "layout.tsx") {
      out.push(relative(ROOT, full));
    }
  }
  return out;
}

const PAGE_MODULES = collectPageModules(join(ROOT, "app"));

describe("App Router page modules export only what Next permits", () => {
  it("found page modules to check (guards the glob)", () => {
    // A glob that silently matches nothing would make the suite below vacuous.
    expect(PAGE_MODULES.length).toBeGreaterThan(20);
  });

  it("no NEW page or layout module carries a disallowed named export", () => {
    const violations: string[] = [];

    for (const rel of PAGE_MODULES) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      for (const name of namedExports(src)) {
        const key = `${rel.split(sep).join("/")}:${name}`;
        if (!ALLOWED.has(name) && !KNOWN.has(key)) {
          violations.push(key);
        }
      }
    }

    expect(
      violations,
      `These page modules carry a named export Next does not permit, which ` +
        `turns \`npx tsc --noEmit\` red as soon as a dev server compiles the ` +
        `page. Drop the \`export\` keyword when nothing else consumes the ` +
        `value, or move it into lib/ and import it. Do NOT add the name to ` +
        `ALLOWED (that list is Next's, not ours) and do NOT add it to KNOWN ` +
        `(that list may only shrink).\n  ${violations.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every KNOWN entry still exists — the backlog cannot go stale", () => {
    // Without this, a fixed violation would linger in KNOWN forever and quietly
    // re-permit itself if someone reintroduced it.
    const live = new Set<string>();
    for (const rel of PAGE_MODULES) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      for (const name of namedExports(src)) {
        live.add(`${rel.split(sep).join("/")}:${name}`);
      }
    }

    const stale = [...KNOWN].filter((k) => !live.has(k));
    expect(
      stale,
      `Fixed — delete these lines from KNOWN:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the parser actually sees a disallowed export (guards the guard)", () => {
    // The regexes above are the whole mechanism. If one stopped matching, the
    // test above would pass forever on a genuinely broken tree.
    expect(namedExports(`export const BECOME_EDITOR_PATH = "/become-editor";`)).toEqual([
      "BECOME_EDITOR_PATH",
    ]);
    expect(namedExports(`export default function Page() {}`)).toEqual([]);
    expect(namedExports(`export const metadata = {};`)).toEqual(["metadata"]);
    expect(namedExports(`export type Foo = string;`)).toEqual([]);
    expect(namedExports(`const A = 1;\nexport { A as pathHelper };`)).toEqual([
      "pathHelper",
    ]);
  });
});
