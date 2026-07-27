/**
 * Import-cycle regression guard.
 *
 * A value-level import cycle in a bundled app is a latent
 * `ReferenceError: Cannot access 'X' before initialization` — a temporal dead
 * zone. Whichever module in the cycle the bundler evaluates second reads a
 * `const`/`class`/function-expression binding from a partner that has not
 * finished evaluating. Whether it throws depends on evaluation order, which
 * changes with chunking, so it shows up as a rare, unreproducible production
 * crash rather than a build error.
 *
 * Production incident this guards: `client/runtime CLIENT_UNHANDLED_REJECTION`
 * on route `/campaigns/:id`, "Cannot access 'sW' before initialization" (also
 * 'sH', 'sB', 's_' — the minified name differs per deploy). Root cause was two
 * cycles in the inspiration client tree:
 *   - TrendingNowSection ⇄ AddToPlannerSlideout (broken by ./trending-item.ts)
 *   - AskPanel ⇄ AskPanelFullPage             (broken by ./ask-shared.tsx)
 *
 * Scope note: this asserts over the two route entry points those cycles were
 * reachable from. One other cycle exists in the repo and is deliberately NOT
 * covered here because it is outside this change's ownership —
 * `lib/editor/pool.ts ⇄ lib/editor/pool-submit.ts`, reachable from
 * `app/editor/queue/page.tsx`. Adding that entry point to ENTRY_POINTS once
 * that cycle is broken is the intended follow-up.
 *
 * `import type` / `import { type X }` edges are ignored: TypeScript erases
 * them, so they cannot produce a TDZ. Dynamic `import()` is ignored for the
 * same reason — it defers evaluation instead of hoisting it.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();

/** Route entry points whose module graphs must stay acyclic. */
const ENTRY_POINTS = [
  "app/inspiration/page.tsx",
  "app/campaigns/[id]/page.tsx",
];

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

/** Resolve a `@/`-aliased or relative specifier to a file on disk. */
function resolveSpecifier(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
  else return null; // bare package — never part of an app-code cycle
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  for (const ext of EXTENSIONS) {
    const candidate = join(base, `index${ext}`);
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  if (existsSync(base) && statSync(base).isFile()) return base;
  return null;
}

const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/g;

/** True when the clause imports ONLY `type`-prefixed specifiers (erased). */
function isTypeOnlyClause(clause: string): boolean {
  if (clause.includes("* as")) return false;
  // `import Default, { ... }` still pulls a runtime binding.
  if (/^\s*import\s+\w/.test(clause)) return false;
  const braced = clause.match(/\{([^}]*)\}/);
  if (!braced) return false;
  const specifiers = braced[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    specifiers.length > 0 && specifiers.every((s) => s.startsWith("type "))
  );
}

/** Build the value-level (TDZ-capable) import graph reachable from `entry`. */
function buildGraph(entry: string): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  const queue = [resolve(ROOT, entry)];
  const seen = new Set<string>(queue);

  while (queue.length > 0) {
    const file = queue.pop() as string;
    let src: string;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      graph.set(file, new Set());
      continue;
    }
    const deps = new Set<string>();
    IMPORT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IMPORT_RE.exec(src)) !== null) {
      const target = resolveSpecifier(match[2], file);
      if (!target) continue;
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
      const typeOnly =
        Boolean(match[1]) ||
        isTypeOnlyClause(src.slice(match.index, IMPORT_RE.lastIndex));
      if (!typeOnly) deps.add(target);
    }
    graph.set(file, deps);
  }
  return graph;
}

/** Tarjan strongly-connected components; returns every cycle (size > 1 or self). */
function findCycles(graph: Map<string, Set<string>>): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) as number, low.get(next) as number));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) as number, index.get(next) as number));
      }
    }
    if (low.get(node) === index.get(node)) {
      const component: string[] = [];
      let popped: string;
      do {
        popped = stack.pop() as string;
        onStack.delete(popped);
        component.push(popped);
      } while (popped !== node);
      if (component.length > 1) cycles.push(component);
    }
  };

  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  for (const [node, deps] of graph) if (deps.has(node)) cycles.push([node]);
  return cycles;
}

describe("client bundle import cycles", () => {
  for (const entry of ENTRY_POINTS) {
    it(`has no value-level import cycle reachable from ${entry}`, () => {
      const graph = buildGraph(entry);
      // Sanity: the graph must actually have been walked, or an always-green
      // assertion would silently replace the guard.
      expect(graph.size).toBeGreaterThan(20);

      const cycles = findCycles(graph).map((c) =>
        c.map((f) => relative(ROOT, f)).sort(),
      );
      expect(
        cycles,
        cycles.length === 0
          ? ""
          : `Import cycle(s) found — each is a latent "Cannot access 'X' before ` +
            `initialization" TDZ crash. Break them with a shared leaf module ` +
            `(see components/inspiration/trending-item.ts):\n` +
            cycles.map((c) => `  - ${c.join("  <->  ")}`).join("\n"),
      ).toEqual([]);
    });
  }
});
