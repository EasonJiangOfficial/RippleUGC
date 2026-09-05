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

/** True when the checkout this process is running in is a sealed QA worktree. */
export function isQaWorktree(cwd: string = process.cwd()): boolean {
  const root = repoRootOf(cwd);
  return root !== null && fs.existsSync(path.join(root, ".env.qa"));
}

/**
 * True when the STRICT QA rules apply: the sealed environment is loaded, OR
 * this is the QA worktree and the shell simply forgot to load it. The second
 * half is the whole point — see the header.
 */
export function qaSealed(
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): boolean {
  return Boolean(env.QA_GUARD || env.QA_LANE) || isQaWorktree(cwd);
}
