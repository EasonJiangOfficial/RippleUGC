/**
 * Resolve the `.env.local` the E2E harness should load.
 *
 * WHY: `.env.local` is gitignored (`.gitignore` → `.env.*`), so a git WORKTREE
 * never has one — only the main checkout does. Agent / ship-agent worktrees live
 * outside the repo (`~/.claude/ship/<repo>/wt-<branch>`), so walking up the
 * directory tree finds nothing either. The result was that every Playwright run
 * from a worktree died in `globalSetup` before a single spec executed:
 *
 *     error: Environment variable not found: DATABASE_URL.
 *
 * `git rev-parse --git-common-dir` is the one thing that always points home: for
 * a worktree it resolves to the MAIN checkout's `.git`, whose parent holds the
 * real `.env.local`. A run started from the main checkout is unaffected — the
 * local file is found first and returned unchanged.
 */

import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

export function envLocalPath(cwd: string = process.cwd()): string {
  const local = path.resolve(cwd, ".env.local");
  if (fs.existsSync(local)) return local;

  try {
    const commonDir = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return path.join(path.dirname(commonDir), ".env.local");
  } catch {
    // Not a git checkout (or no git). Return the original path so the caller
    // fails with the same message it always did, rather than a new one.
    return local;
  }
}
