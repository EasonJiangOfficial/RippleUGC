/**
 * Pure helper for the portfolio worker's build-output lookup.
 *
 * The build pipeline runs `npm install && npm run build` inside the LLM-
 * generated Astro project (the "npm cwd"). Astro defaults `outDir` to
 * `./dist` relative to the project root, so the build output MUST land at
 * `<npm cwd>/dist/` — anywhere else means the LLM mis-configured the build.
 *
 * This module exports a single function so the dist-path formula is:
 *
 *   - Centralized — no other code in the worker may compute a dist path
 *     ad-hoc; it must call `expectedDistDir(npmCwd)`.
 *   - Unit-testable — covered by `__tests__/lib/portfolio-dist-path.test.ts`
 *     which pins the formula against the npm cwd basis.
 *   - Symmetric with the cwd passed to `npm run build` — refactors that
 *     change one without the other will fail the colocated test.
 *
 * Pure module — no fs, no Prisma, no env reads. Safe to import from tests.
 */
import path from "path";

/**
 * Return the absolute path where Astro's `astro build` writes its static
 * `dist/` output, given the directory the worker uses as the `npm run build`
 * cwd (i.e. the root of the LLM-generated Astro project).
 *
 * The formula is intentionally trivial — joining `"dist"` onto the npm cwd
 * — and is encoded here so it is hard to drift accidentally during a
 * refactor of the worker module. See the colocated test which fails if
 * either side of the invariant moves without the other.
 *
 * @param npmCwd absolute path to the directory `npm run build` was spawned
 *   from. This MUST be the same directory passed as `cwd` to `runInStream`
 *   for the build step, or the lookup will not find the output.
 */
export function expectedDistDir(npmCwd: string): string {
  return path.join(npmCwd, "dist");
}
