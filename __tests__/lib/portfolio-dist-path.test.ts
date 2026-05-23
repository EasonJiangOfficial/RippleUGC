/**
 * Tests for the portfolio worker's dist-path lookup.
 *
 * Background — the symptom this pins against:
 *   In production the Portfolio Maker would (a) successfully run `claude` /
 *   `ugc-portfolio-maker` so the LLM wrote a complete Astro project into
 *   `<workdir>/out/`, (b) `npm install` and `npm run build` would both
 *   succeed (Astro logs `[build] Complete!` and writes `_astro/*` chunks),
 *   and then (c) the worker would tag the job as FAILED with
 *   "Generated site build produced no dist/ output".
 *
 *   The root cause class is a directory mismatch — the dist-path lookup
 *   anchored at the wrong base relative to the npm cwd. Astro's default
 *   `outDir` is `dist/` relative to project root, and the project root
 *   for our run IS the npm cwd. So `existsSync(distDir)` MUST be checked
 *   at `<npm cwd>/dist/` — never `<workdir>/dist/` or any other base.
 *
 * What we pin here:
 *   1. `expectedDistDir(npmCwd)` returns `<npmCwd>/dist` for normal,
 *      trailing-slash, and absolute path inputs.
 *   2. The worker module USES `expectedDistDir` rather than computing the
 *      dist path ad-hoc — verified by reading `worker/portfolio.ts` source
 *      and asserting:
 *        - It imports `expectedDistDir`.
 *        - The `distDir = ...` line uses `expectedDistDir(siteDir)` and
 *          there is no remaining `path.join(workdir, "dist")` (the buggy
 *          pattern we're guarding against).
 *        - `siteDir` is itself defined as `path.join(workdir, "out")` — so
 *          the same base is used for the npm cwd AND the dist lookup.
 *
 *   (2) is a deliberately surface-y assertion. A future refactor that
 *   renames `siteDir` is fine, but moving the dist-path computation off
 *   `expectedDistDir` is the exact thing we want CI to reject.
 *
 *   Pure tests — no Prisma, no spawn, no fs writes. The worker source is
 *   read with `readFileSync` and grepped with literal substring checks.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { expectedDistDir } from "@/lib/portfolio/dist-path";

describe("expectedDistDir()", () => {
  it("joins 'dist' onto a posix-style npm cwd", () => {
    expect(expectedDistDir("/tmp/portfolio-abc-123/out")).toBe(
      path.join("/tmp/portfolio-abc-123/out", "dist"),
    );
  });

  it("works for a relative npm cwd (path.join is platform-aware)", () => {
    expect(expectedDistDir("out")).toBe(path.join("out", "dist"));
  });

  it("normalizes a trailing separator on the npm cwd", () => {
    // path.join collapses the trailing separator → still ends at /dist
    // without a duplicate separator.
    const got = expectedDistDir(`/tmp/wd/out${path.sep}`);
    expect(got.endsWith(`${path.sep}dist`)).toBe(true);
    expect(got).not.toContain(`${path.sep}${path.sep}`);
  });

  it("returns a different basis when the npm cwd differs — the invariant", () => {
    // The dist lookup MUST follow the npm cwd, not a fixed workdir-root.
    // If someone reverts to `path.join(workdir, "dist")`, this test still
    // passes as a unit (it's pure), but the source-grep below catches it.
    const a = expectedDistDir("/tmp/wd/out");
    const b = expectedDistDir("/tmp/wd");
    expect(a).not.toBe(b);
    expect(a).toBe(path.join("/tmp/wd/out", "dist"));
    expect(b).toBe(path.join("/tmp/wd", "dist"));
  });
});

describe("worker/portfolio.ts — dist-path lookup is anchored on npm cwd", () => {
  const workerSrc = readFileSync(
    path.resolve(process.cwd(), "worker/portfolio.ts"),
    "utf8",
  );

  it("imports expectedDistDir from @/lib/portfolio/dist-path", () => {
    expect(workerSrc).toContain(
      'import { expectedDistDir } from "@/lib/portfolio/dist-path"',
    );
  });

  it("defines siteDir as workdir + 'out' (the npm cwd basis)", () => {
    // The npm cwd basis is the LLM-output dir. Pinning the literal makes the
    // colocated assertion below — that distDir is computed FROM siteDir —
    // a meaningful check that the dist-lookup base matches the npm cwd.
    expect(workerSrc).toContain('const siteDir = path.join(workdir, "out");');
  });

  it("computes distDir via expectedDistDir(siteDir) — same base as npm cwd", () => {
    expect(workerSrc).toContain("const distDir = expectedDistDir(siteDir);");
  });

  it("passes siteDir as the cwd to `npm install` and `npm run build`", () => {
    // The dist lookup is meaningless if `npm run build` runs from a
    // different directory. Pin that the same `siteDir` is passed as the
    // cwd to both child-process calls.
    expect(workerSrc).toContain('["install", "--no-audit", "--no-fund", "--ignore-scripts"],\n      siteDir,');
    expect(workerSrc).toContain('await runInStream("npm", ["run", "build"], siteDir,');
  });

  it("does NOT compute the dist path against the workdir root (the legacy bug)", () => {
    // The exact shape that would re-introduce the production failure mode:
    //   const distDir = path.join(workdir, "dist");
    // Catches verbatim regressions, including the common variations.
    expect(workerSrc).not.toMatch(/distDir\s*=\s*path\.join\(\s*workdir\s*,\s*["']dist["']\s*\)/);
    // And reject any inline `path.join(...,"dist")` for distDir assignment
    // that doesn't go through expectedDistDir — keeps the formula centralized.
    expect(workerSrc).not.toMatch(/const\s+distDir\s*=\s*path\.join\(/);
  });
});
