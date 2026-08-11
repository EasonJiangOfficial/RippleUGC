/**
 * Guard for `e2e/env-local-path.ts`.
 *
 * The Playwright suite is run from git WORKTREES (ship-agent trees under
 * `~/.claude/ship/`, agent trees under `.claude/worktrees/`). `.env.local` is
 * gitignored, so it only ever exists in the MAIN checkout — resolving it from
 * `process.cwd()` made every worktree run die in `globalSetup` with
 * "Environment variable not found: DATABASE_URL" before a single spec ran.
 *
 * Real git repo + real `git worktree add`, because the whole behaviour under
 * test IS git's worktree layout.
 */

import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";

import { envLocalPath } from "../e2e/env-local-path";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

// realpath: macOS tmpdir is a symlink (/var → /private/var) and git reports the
// resolved path, so the expectations below must compare resolved paths too.
const tmpRoot = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "env-local-path-")),
);
const mainRepo = path.join(tmpRoot, "main");
const worktree = path.join(tmpRoot, "wt");

fs.mkdirSync(mainRepo);
git(mainRepo, "init", "-q", "-b", "main");
git(mainRepo, "config", "user.email", "test@example.com");
git(mainRepo, "config", "user.name", "test");
fs.writeFileSync(path.join(mainRepo, "README"), "x");
fs.writeFileSync(path.join(mainRepo, ".gitignore"), ".env.*\n");
git(mainRepo, "add", "-A");
git(mainRepo, "commit", "-qm", "init");
// Only the main checkout has one — exactly like the real repo.
fs.writeFileSync(path.join(mainRepo, ".env.local"), "DATABASE_URL=postgres://x\n");
git(mainRepo, "worktree", "add", "-q", "-b", "feature", worktree);

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("envLocalPath", () => {
  it("returns the local .env.local when the cwd has one", () => {
    expect(envLocalPath(mainRepo)).toBe(path.join(mainRepo, ".env.local"));
  });

  it("falls back to the MAIN checkout's .env.local from a worktree", () => {
    expect(fs.existsSync(path.join(worktree, ".env.local"))).toBe(false);
    expect(envLocalPath(worktree)).toBe(path.join(mainRepo, ".env.local"));
  });

  it("resolves to a file that actually exists (dotenv would no-op otherwise)", () => {
    expect(fs.existsSync(envLocalPath(worktree))).toBe(true);
  });

  it("falls back to cwd/.env.local outside a git checkout", () => {
    const plain = path.join(tmpRoot, "not-a-repo");
    fs.mkdirSync(plain, { recursive: true });
    expect(envLocalPath(plain)).toBe(path.join(plain, ".env.local"));
  });
});
