/**
 * Every hard-coded internal link must resolve to a real App Router route.
 *
 * ⚠️ A nav item that 404s is worse than no nav item — the creator reads it as
 * the app being broken, not as the feature being gone. This guard exists
 * because a whole index page of them survived a redesign: `app/preview/page.tsx`
 * listed ten screenshot-staging links whose target pages had all been deleted,
 * so every single card on it 404'd. Nothing caught it, because deleting a page
 * does not break the file that links to it.
 *
 * SCOPE — deliberately narrow, so this stays a fact rather than a guess:
 *   • Only `href="/literal"` / `href: "/literal"` string literals. Template
 *     literals and computed hrefs are not checked; they cannot be resolved
 *     statically, and a guard that guesses at them would be noise.
 *   • Only `app/`, `components/`, `lib/`. Test fixtures are exempt — a test may
 *     legitimately render `<a href="/planner">` as an inert DOM sample.
 *   • `/api/*` is exempt: those are fetch targets, not navigations.
 *
 * ADDING A LINK TO A PAGE THAT DOES NOT EXIST YET? Build the page in the same
 * change, or don't ship the link. That is the whole rule.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SOURCE_DIRS = ["app", "components", "lib"];

/** Every `page.tsx` / `route.ts` in `app/`, as a matchable URL pattern. */
function appRoutePatterns(): RegExp[] {
  const routes: string[] = [];
  const appRoot = path.join(ROOT, "app");
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/^(page|route)\.(tsx|ts|jsx|js)$/.test(entry.name)) {
        // RELATIVE to app/, not to the repo — slicing an absolute path here
        // yields `/private/tmp/.../app/dashboard` and matches nothing, which
        // reports every link in the codebase as dead.
        const url =
          "/" +
          path
            .relative(appRoot, dir)
            .split(path.sep)
            // Route groups — `app/(creator)/dashboard` serves `/dashboard`.
            .filter((seg) => seg && !/^\(.*\)$/.test(seg))
            .join("/");
        routes.push(url === "/" ? "/" : url.replace(/\/$/, ""));
      }
    }
  };
  walk(appRoot);
  return routes.map(
    (r) =>
      new RegExp(
        "^" +
          r
            // Catch-all `[...slug]` swallows the rest of the path.
            .replace(/\[\.\.\.[^\]]+\]/g, ".+")
            // A single dynamic segment matches one path segment.
            .replace(/\[[^\]]+\]/g, "[^/]+") +
          "$",
      ),
  );
}

/** Hard-coded internal hrefs, as `path -> the files that link to it`. */
function literalHrefs(): Map<string, string[]> {
  const out = execFileSync(
    "grep",
    // `-E` MUST be its own argument. Bundled as `-Ehref…` the short-flag
    // parser reads it as `-E -h -r -e -f`, and `-f` then eats the pattern as a
    // filename — the guard finds nothing and passes vacuously. That is what the
    // "not vacuously green" assertion above is guarding.
    ["-rno", "-E", 'href[:=] *"/[^"]*"', "--include=*.tsx", "--include=*.ts", ...SOURCE_DIRS],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 1e8 },
  );
  const found = new Map<string, string[]>();
  for (const line of out.split("\n")) {
    // grep -rno emits `path:lineno:match`.
    const at = line.indexOf(":");
    if (at < 0) continue;
    const file = line.slice(0, at);
    if (file.includes("__tests__") || file.includes(".test.")) continue;
    const m = line.match(/href[:=] *"(\/[^"]*)"/);
    if (!m) continue;
    const href = m[1].split("?")[0].split("#")[0];
    if (href.startsWith("/api/")) continue;
    found.set(href, [...(found.get(href) ?? []), file]);
  }
  return found;
}

describe("internal links resolve to real routes", () => {
  const patterns = appRoutePatterns();
  const hrefs = literalHrefs();

  it("finds routes and links at all (the guard is not vacuously green)", () => {
    expect(patterns.length).toBeGreaterThan(100);
    expect(hrefs.size).toBeGreaterThan(30);
  });

  it("no hard-coded href points at a route that does not exist", () => {
    const dead = [...hrefs.entries()]
      .filter(([href]) => !patterns.some((p) => p.test(href)))
      .map(([href, files]) => `${href}  ←  ${[...new Set(files)].join(", ")}`)
      .sort();
    expect(dead).toEqual([]);
  });
});
