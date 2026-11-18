#!/usr/bin/env node
// vercel.json `ignoreCommand`. Exit 0 = SKIP the build, anything else = BUILD.
// No main-module guard, on purpose: a guard that misreads its own path (a
// symlinked checkout) ran nothing and exited 0, which SKIPPED the build. A
// throw, a failed import or a missing env var exits non-zero and builds.
import { decide, gitDiff } from "./vercel-ignore-build.mjs";

let verdict;
try {
  verdict = decide(process.env, gitDiff);
} catch (error) {
  verdict = { skip: false, reason: `error: ${error instanceof Error ? error.message : String(error)}` };
}
console.log(`ignore-build: ${verdict.skip === true ? "SKIP" : "BUILD"} (${verdict.reason})`);
process.exit(verdict.skip === true ? 0 : 1);
