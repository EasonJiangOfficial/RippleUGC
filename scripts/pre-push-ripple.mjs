#!/usr/bin/env node
// Ripple-only gate. Installation is separate; no shipping or review automation.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const gate = path.join(os.homedir(), ".claude/bin/test-gate");
const qa = ["scripts/qa/infra/qa.sh"];

/**
 * The gate checks the WORKING TREE, not the commits being pushed, so an edited
 * or staged tracked file would let tsc and the suite pass on code the push does
 * not carry (or fail on code it does not). Untracked files are allowed: the
 * main checkout always carries untracked artifacts/.
 */
function trackedEdits(io) {
  const r = io.run(["git", "status", "--porcelain", "--untracked-files=no", "--", ".", ":(exclude)next-env.d.ts"]);
  if (r.status !== 0) return "tracked files could not be checked";
  const files = r.stdout.split("\n").filter(Boolean).map(line => line.slice(3));
  return files.length ? `tracked files have uncommitted or staged edits (${files.slice(0, 5).join(", ")})` : null;
}

/**
 * git feeds a pre-push hook one line per ref: `<local ref> <local sha> <remote ref> <remote sha>`.
 * Deletions (an all-zero local sha) and tags carry no new code to test.
 */
export function parsePushedRefs(text) {
  return String(text ?? "")
    .split("\n")
    .map(line => line.trim().split(/\s+/))
    .filter(parts => parts.length >= 4)
    .map(([localRef, localSha]) => ({ localRef, localSha }))
    .filter(({ localRef, localSha }) => !/^0+$/.test(localSha) && !localRef.startsWith("refs/tags/"));
}

export async function runGate(io) {
  if (![".env.qa", ".claude/test-gate.json", "scripts/qa/infra/qa.sh", gate].every(io.exists)) {
    io.report("Required QA runner, configuration or test gate is missing; push refused.");
    return 1;
  }
  // The gate tests this checkout's HEAD. A push of any other commit (e.g.
  // `git push origin other-branch` or `HEAD~3:feat`) would go out untested.
  const pushed = io.pushed ? io.pushed() : [];
  if (pushed.length > 0) {
    const head = io.run(["git", "rev-parse", "HEAD"]);
    const headSha = head.status === 0 ? head.stdout.trim() : "";
    const other = pushed.find(ref => ref.localSha !== headSha);
    if (!headSha || other) {
      io.report(`pushing ${other ? other.localRef : "a ref"} at a commit that is not this checkout's HEAD; the gate only tests HEAD. Check it out and push from there. Push refused.`);
      return 1;
    }
  }
  const dirty = io.run(["git", "status", "--porcelain", "--", "next-env.d.ts"]);
  if (dirty.status !== 0 || dirty.stdout.trim()) {
    io.report("next-env.d.ts has edits or could not be checked; preserve them before running the QA TSC gate.");
    return 1;
  }
  const edits = trackedEdits(io);
  if (edits) {
    io.report(`${edits}. The gate tests the working tree, not the pushed commits: commit or stash them, then push again. Push refused.`);
    return 1;
  }
  if (!await io.acquire()) { io.report("Full-suite lock unavailable; push refused."); return 1; }
  try {
    const current = io.run(["git", "status", "--porcelain", "--", "next-env.d.ts"]);
    if (current.status !== 0 || current.stdout.trim()) {
      io.report("next-env.d.ts changed while waiting for the lock; push refused.");
      return 1;
    }
    const late = trackedEdits(io);
    if (late) {
      io.report(`${late} while waiting for the lock; push refused.`);
      return 1;
    }
    const tsc = io.run([...qa, "tsc", "--noEmit"]);
    if (tsc.status !== 0) return tsc.status ?? 1;
    // Receipt checks use the guarded Node entry too. The contract itself
    // invokes qa.sh vitest, so a missing .env.qa can never fall back to bare tests.
    const receipt = io.run([...qa, "node", gate, "status", "."]);
    if (receipt.status === 0) return 0;
    return io.run([...qa, "node", gate, "run", "."]).status ?? 1;
  } finally { io.release(); }
}

/**
 * @param {boolean} registerSignals
 * @param {{existsSync: (path: string) => boolean, mkdirSync: (path: string) => unknown, writeFileSync: (path: string, data: string) => void, readFileSync: (path: string, encoding: "utf8") => string, unlinkSync: (path: string) => void, rmdirSync: (path: string) => void}} files
 * @param {() => number} now
 */
export function productionIO(registerSignals = true, files = fs, now = Date.now) {
  const lock = "/private/tmp/ripple-fullsuite.lock";
  const receipt = `${process.pid} ripple-pre-push ${now()}-${Math.random()}`;
  let owned = false;
  const release = () => {
    if (!owned) return;
    try {
      if (files.readFileSync(`${lock}.owner`, "utf8") !== receipt) return;
      files.unlinkSync(`${lock}.owner`);
      files.rmdirSync(lock);
    } catch { /* Never remove another owner's lock or a nonempty directory. */ }
    owned = false;
  };
  if (registerSignals) {
    process.once("SIGINT", () => { release(); process.exit(130); });
    process.once("SIGTERM", () => { release(); process.exit(143); });
    process.once("exit", release);
  }
  // The hook's stdin lists the refs being pushed. A manual run from a terminal
  // has a TTY there and nothing to read.
  let pushedRefs = null;
  return {
    pushed: () => {
      if (pushedRefs === null) {
        let text = "";
        try { if (!process.stdin.isTTY) text = files.readFileSync(0, "utf8"); } catch { text = ""; }
        pushedRefs = parsePushedRefs(text);
      }
      return pushedRefs;
    },
    exists: value => files.existsSync(value),
    report: message => console.error(`pre-push: ${message}`),
    run: argv => {
      const capture = argv[0] === "git";
      const result = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", stdio: capture ? "pipe" : "inherit" });
      return { status: result.status ?? 1, stdout: result.stdout ?? "" };
    },
    acquire: async () => {
      if (process.env.FULLSUITE_LOCK && process.env.FULLSUITE_LOCK !== lock) return false;
      const deadline = now() + 900_000;
      while (true) {
        try {
          files.mkdirSync(lock);
          try { files.writeFileSync(`${lock}.owner`, receipt); }
          catch { files.rmdirSync(lock); return false; }
          owned = true;
          return true;
        } catch (error) {
          if (error.code !== "EEXIST" || now() >= deadline) return false;
        }
        await new Promise(resolve => setTimeout(resolve, 5_000));
      }
    },
    release,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (root.status !== 0) process.exitCode = 1;
  else {
    process.chdir(root.stdout.trim());
    try { process.exitCode = await runGate(productionIO()); }
    catch (error) { console.error("pre-push: gate failed; push refused.", error.message); process.exitCode = 1; }
  }
}
