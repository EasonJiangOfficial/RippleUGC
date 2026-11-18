// Vercel Ignored Build Step: the decision. vercel.json `ignoreCommand` runs
// scripts/vercel-ignore-build-cli.mjs, which exits 0 = SKIP the build and
// 1 = BUILD, and builds on anything unexpected.
//
// Skips a PREVIEW build only when every file changed since this branch's last
// successful deployment (VERCEL_GIT_PREVIOUS_SHA) is a test, doc or QA-harness
// file. Production, main, and a missing env var always build. Deliberately NOT
// skipped, because the app imports them:
//   - e2e/visual/**: the app/review/harness/** pages import its harness
//     components and fixtures (@/e2e/visual/...);
//   - worker/**: app/api/brand/messaging/discord/send-digest-now imports
//     @/worker/daily-discord-digest;
//   - scripts/qa/guard/qa-worktree.ts: next.config.ts imports it.
// Pinned by scripts/__tests__/vercel-ignore-build.test.ts, which also walks the
// app's import graph and fails when it reaches a file this would skip.
import { execFileSync } from "node:child_process";

const SKIPPABLE = /^(?:docs\/|e2e\/(?!visual\/)|integration\/|scripts\/qa\/|\.claude\/)|(^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$|\.md$/;
const ALWAYS_BUILD = new Set(["scripts/qa/guard/qa-worktree.ts"]);

/** @param {string} file a repo-relative path */
export function isSkippable(file) {
  return !ALWAYS_BUILD.has(file) && SKIPPABLE.test(file);
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {(base: string, head: string) => string[] | null} changedFiles null = cannot diff
 * @returns {{ skip: boolean, reason: string }}
 */
export function decide(env, changedFiles) {
  if (env.VERCEL_ENV !== "preview") {
    return { skip: false, reason: `not a preview (VERCEL_ENV=${env.VERCEL_ENV ?? "unset"})` };
  }
  if (env.VERCEL_GIT_COMMIT_REF === "main") {
    return { skip: false, reason: "a deploy of main always builds" };
  }
  const base = env.VERCEL_GIT_PREVIOUS_SHA;
  if (!base) return { skip: false, reason: "first deployment of this branch" };
  const head = env.VERCEL_GIT_COMMIT_SHA;
  if (!head) return { skip: false, reason: "VERCEL_GIT_COMMIT_SHA is unset" };
  const files = changedFiles(base, head);
  if (files === null) return { skip: false, reason: `cannot diff against ${base} (shallow clone?)` };
  if (files.length === 0) return { skip: false, reason: "no file changes (a redeploy)" };
  const app = files.filter((f) => !isSkippable(f));
  if (app.length > 0) return { skip: false, reason: `app files changed: ${app.slice(0, 5).join(", ")}` };
  return { skip: true, reason: `only tests, docs and QA files changed since ${base}` };
}

/**
 * `--no-renames`: a file moved out of app/ into docs/ must list its OLD path,
 * or the move would read as docs-only and skip the build that drops the file.
 */
export function gitDiff(base, head) {
  try {
    const out = execFileSync("git", ["diff", "--name-only", "--no-renames", base, head], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").filter(Boolean);
  } catch {
    return null;
  }
}
