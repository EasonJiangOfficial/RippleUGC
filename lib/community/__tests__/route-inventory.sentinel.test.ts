/**
 * ROUTE-INVENTORY SENTINEL (codex r4 directive F / test 6).
 *
 * The read-only "View as" scope guard lives route-by-route. The failure mode it
 * cannot see coming is a BRAND-NEW route: someone adds a GET that returns the
 * acting creator's connected-account data and forgets the relation predicate —
 * nothing existing goes red, the leak just ships. This test closes that hole by
 * asserting the checked-in classification map is EXHAUSTIVE over the filesystem
 * in BOTH directions: every app/api/**\/route.ts has a conscious class, and the
 * map carries no stale entry. A new/renamed/deleted route -> RED until a human
 * classifies it.
 *
 * Deleting a map entry (or adding a route file) turns this suite RED — that is
 * the whole point (the mutation-smoke target for directive F).
 */
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import {
  IMPERSONATION_ROUTE_CLASSES,
  isImpersonationRouteClass,
} from "@/lib/community/impersonation-route-classes";

const REPO_ROOT = process.cwd();
const API_DIR = join(REPO_ROOT, "app", "api");

/** Recursively collect every `route.ts` under app/api, as repo-root-relative POSIX paths. */
function collectRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRouteFiles(abs));
    } else if (entry.isFile() && entry.name === "route.ts") {
      // Normalize to forward slashes so the keys match on every OS.
      out.push(relative(REPO_ROOT, abs).split(sep).join("/"));
    }
  }
  return out;
}

const onDisk = collectRouteFiles(API_DIR).sort();
const mapped = Object.keys(IMPERSONATION_ROUTE_CLASSES).sort();

describe("impersonation route-inventory sentinel (F)", () => {
  it("discovers a realistic number of API routes (guards against a broken glob)", () => {
    // If the recursion silently matched nothing/one file, every other assertion
    // below would pass vacuously. RippleUGC has hundreds of routes.
    expect(onDisk.length).toBeGreaterThan(100);
  });

  it("EVERY app/api/**/route.ts appears in the classification map (a new route -> RED)", () => {
    const unclassified = onDisk.filter(
      (f) => !(f in IMPERSONATION_ROUTE_CLASSES),
    );
    expect(
      unclassified,
      `Unclassified route(s) — add each to lib/community/impersonation-route-classes.ts ` +
        `with a view-as class. If it returns the acting creator's connected-account/` +
        `platform-post data under "View as", it MUST scope by relation:\n${unclassified.join(
          "\n",
        )}`,
    ).toEqual([]);
  });

  it("the map carries NO stale entry (a deleted/renamed route -> RED)", () => {
    const onDiskSet = new Set(onDisk);
    const stale = mapped.filter((f) => !onDiskSet.has(f));
    expect(
      stale,
      `Stale map entr(ies) — the route file no longer exists; remove from the map:\n${stale.join(
        "\n",
      )}`,
    ).toEqual([]);
  });

  it("every classification is one of the four valid classes", () => {
    const invalid = Object.entries(IMPERSONATION_ROUTE_CLASSES)
      .filter(([, cls]) => !isImpersonationRouteClass(cls))
      .map(([f, cls]) => `${f} -> ${cls}`);
    expect(invalid, `Invalid class value(s):\n${invalid.join("\n")}`).toEqual(
      [],
    );
  });

  it("map size exactly equals the on-disk route count (bijection)", () => {
    // Redundant with the two direction checks, but pins the invariant crisply so
    // an off-by-one in either direction is unmistakable in the diff.
    expect(mapped.length).toBe(onDisk.length);
  });
});
