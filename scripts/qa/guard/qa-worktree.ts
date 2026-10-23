/**
 * Is this checkout a sealed V2 QA worktree?
 *
 * ⛔ WHY THIS IS NOT `process.env.QA_GUARD`.
 *
 * The three shared safety rails (e2e/assert-local-database.ts,
 * playwright.config.ts, integration/db.ts) were made conditional on QA_GUARD /
 * QA_LANE so they stayed inert on `v2/catchup` and for the owner's own runs.
 * That inverted them: the hazard those findings named was *"a hunter who
 * exported a lane DATABASE_URL and FORGOT `. scripts/qa/infra/env.sh`"* — and
 * in exactly that shell QA_GUARD is unset, so the rail was not there either.
 * Measured: with QA_GUARD unset, `assertLocalDatabase("…/ripplev2")` passed and
 * `playwright test --list` listed the whole suite against localhost:3000.
 *
 * A rail may not be keyed off the variable whose absence IS the hazard. So it
 * is keyed off the TREE instead: `.env.qa` sits at the root of the QA worktree,
 * is gitignored (`.gitignore` line 207, `.env*`), and exists in no other
 * checkout. Present -> this is a QA lane and the strict rules apply, whatever
 * the shell forgot to export. Absent -> every rule below is inert, exactly as
 * it is on v2/catchup and on the owner's machine.
 */

import fs from "node:fs";
import path from "node:path";

/** The nearest ancestor of `from` that holds a package.json, or null. */
function repoRootOf(from: string): string | null {
  let dir = path.resolve(from);
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** The root of the sealed QA worktree this process is running in, or null.
 *  ROUND 5: exported because `playwright.config.ts` needs an ABSOLUTE path to
 *  the guard. It used to reach it with `createRequire(import.meta.url)`, and
 *  playwright transpiles this repo's `.ts` config to CJS (package.json has no
 *  `"type": "module"`), so `import.meta` was a PARSE error and the whole config
 *  died — `qa.sh playwright --list` never listed a test. Fail-closed, but the
 *  ONE documented Playwright door was dead, which is what pushes a hunter to
 *  the bare CLI form that round 5 is closing. */
export function qaWorktreeRoot(cwd: string = process.cwd()): string | null {
  const root = repoRootOf(cwd);
  return root !== null && fs.existsSync(path.join(root, ".env.qa")) ? root : null;
}

/** True when the checkout this process is running in is a sealed QA worktree. */
export function isQaWorktree(cwd: string = process.cwd()): boolean {
  return qaWorktreeRoot(cwd) !== null;
}

/**
 * True when the STRICT QA rules apply.
 *
 * ⛔ ROUND 6: THE `env.QA_GUARD || env.QA_LANE` HALF IS GONE. It was PRESENCE
 * of a variable — the exact predicate round 4 removed from `next.config.ts`
 * and round 5 removed from `createdb-lane.sh` / `reset-lane-db.sh`, and this
 * was its last copy. `env.sh` exports both variables, and a `NODE_OPTIONS=…`
 * prefix strips the preload while leaving them behind, so that half read
 * "sealed" for a process with no guard in it. Worse, it was an OR: it could
 * only ever turn the rails ON in a tree that has none, never report the truth.
 *
 * What is left is two FACTS, neither of which a shell can fake:
 *   - the TREE — `.env.qa` at the worktree root, which exists in no other
 *     checkout, so a hunter who exported a lane DATABASE_URL and forgot
 *     `. scripts/qa/infra/env.sh` still gets the rails; and
 *   - the guard actually INSTALLED in this process
 *     (`globalThis.__qaPreflightInstalled`), which is what
 *     `qa-preflight.cjs#guardInstalled()` reads and what `next.config.ts`
 *     already keys off.
 *
 * The second is kept for the one shape the first misses: a guarded process
 * whose cwd is outside the QA worktree (a child spawned with `cwd:` elsewhere).
 * `env` stays in the signature so existing callers are unchanged; it is no
 * longer read.
 */
export function qaSealed(
  _env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): boolean {
  return (
    isQaWorktree(cwd) ||
    (globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled === true
  );
}
