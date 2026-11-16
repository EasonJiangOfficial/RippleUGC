#!/usr/bin/env node
// Vercel Ignored Build Step (vercel.json `ignoreCommand`). Exit 0 = SKIP the
// build, exit 1 = BUILD. Anything unexpected builds.
//
// Skips a PREVIEW build only when every file changed since this branch's last
// successful deployment (VERCEL_GIT_PREVIOUS_SHA) is a test, doc or QA-harness
// file. Production always builds. Deliberately NOT skipped:
//   - worker/**: app/api/brand/messaging/discord/send-digest-now imports
//     @/worker/daily-discord-digest, so worker code reaches the bundle;
//   - scripts/qa/guard/qa-worktree.ts: next.config.ts imports it.
// Pinned by scripts/__tests__/vercel-ignore-build.test.ts.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKIPPABLE = /^(docs|e2e|integration|scripts\/qa|\.claude)\/|(^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$|\.md$/;
const ALWAYS_BUILD = new Set(["scripts/qa/guard/qa-worktree.ts"]);

/**
 * @param {Record<string, string | undefined>} env
 * @param {(base: string, head: string) => string[] | null} changedFiles null = cannot diff
 * @returns {{ skip: boolean, reason: string }}
 */
export function decide(env, changedFiles) {
  if (env.VERCEL_ENV === "production" || env.VERCEL_GIT_COMMIT_REF === "main") {
    return { skip: false, reason: "production always builds" };
  }
  const base = env.VERCEL_GIT_PREVIOUS_SHA;
  if (!base) return { skip: false, reason: "first deployment of this branch" };
  const files = changedFiles(base, env.VERCEL_GIT_COMMIT_SHA || "HEAD");
  if (files === null) return { skip: false, reason: `cannot diff against ${base} (shallow clone?)` };
  if (files.length === 0) return { skip: false, reason: "no file changes (a redeploy)" };
  const app = files.filter((f) => ALWAYS_BUILD.has(f) || !SKIPPABLE.test(f));
  if (app.length > 0) return { skip: false, reason: `app files changed: ${app.slice(0, 5).join(", ")}` };
  return { skip: true, reason: `only tests, docs and QA files changed since ${base}` };
}

function gitDiff(base, head) {
  try {
    const out = execFileSync("git", ["diff", "--name-only", base, head], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").filter(Boolean);
  } catch {
    return null;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let verdict;
  try {
    verdict = decide(process.env, gitDiff);
  } catch (error) {
    verdict = { skip: false, reason: `error: ${error instanceof Error ? error.message : String(error)}` };
  }
  console.log(`ignore-build: ${verdict.skip ? "SKIP" : "BUILD"} (${verdict.reason})`);
  process.exit(verdict.skip ? 0 : 1);
}
