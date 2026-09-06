/**
 * Guards the full-suite gate itself.
 *
 * Two defects this locks down, both measured on 2026-08-24:
 *  1. The Stop hook ran the full suite with no regard for machine load, so with
 *     five agents working it reported `Tests 1 failed | 28097 passed` for a file
 *     that passed 3/3 in 1.05s run alone at load 47.41. A false red costs a real
 *     investigation and is indistinguishable from the true red the gate exists
 *     to catch. The hook must take the same mutex the agents take.
 *  2. Nothing ran the full suite on the MERGED head of main, so a red main sat
 *     for hours. scripts/main-canary.sh does, and it must never make a working
 *     agent queue behind it.
 *
 * These assert FLOORS, not exact text — tightening the numbers later is fine,
 * losing the behaviour is not.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const hook = read(".claude/hooks/enforce-tests.sh");
const canary = read("scripts/main-canary.sh");
const lib = read("scripts/fullsuite.sh");

describe("full-suite mutex", () => {
  it("the library releases the lock from a trap, so a killed run cannot wedge the box", () => {
    expect(lib).toMatch(/trap fullsuite_lock_release EXIT/);
    expect(lib).toMatch(/rmdir "\$FULLSUITE_LOCK"/);
  });

  it("uses the same lock path every agent takes by hand (HANDOFF.md)", () => {
    expect(lib).toContain("/private/tmp/ripple-fullsuite.lock");
  });

  it("keeps the lock DIRECTORY empty, so rmdir can actually release it", () => {
    // The first run of this helper wrote an owner file INSIDE the lock dir.
    // rmdir then failed on a non-empty directory, the lock leaked, and every
    // other taker was refused forever. Agents also release it by hand with
    // rmdir, so nothing may ever be written inside.
    expect(lib).not.toMatch(/> *"\$FULLSUITE_LOCK\//);
    expect(lib).toMatch(/"\$FULLSUITE_LOCK\.owner"/);
  });

  it("the Stop hook queues for the lock instead of competing", () => {
    expect(hook).toMatch(/source "\$HOOK_DIR\/\.\.\/\.\.\/scripts\/fullsuite\.sh"/);
    expect(hook).toMatch(/fullsuite_lock_acquire/);
    expect(hook).toMatch(/fullsuite_lock_release/);
    // It must not INVOKE vitest outside the helper — the helper is what holds
    // the lock. Mentions inside an echo (the "how to reproduce" hint) are fine.
    const invocations = hook
      .split("\n")
      .filter((l) => l.includes("npx vitest run") && !/^\s*(echo|#)/.test(l));
    expect(invocations).toEqual([]);
  });

  it("no per-turn Stop hook runs the suite — tests moved to the git pre-push gate (2026-09-05)", () => {
    // Owner: "just run the tests in the pre-push test gate." The per-turn hook ran the
    // full suite after every turn (p50 64 s, 486 kB of tsc output injected into context
    // in one week) and slowed sessions down. `.git/hooks/pre-push` →
    // ~/.claude/bin/pre-push-test-gate now runs tsc + test-gate and refuses a red push,
    // and it takes the same mutex via scripts/fullsuite.sh. enforce-tests.sh stays on
    // disk for reference; it must not be registered.
    const settings = JSON.parse(read(".claude/settings.json"));
    const stopHooks = ((settings.hooks?.Stop ?? []) as { hooks: { command: string }[] }[]).flatMap(
      (g) => g.hooks,
    );
    expect(stopHooks.filter((h) => h.command.includes("enforce-tests.sh"))).toEqual([]);
  });

  it("the canary takes the lock NON-BLOCKING, so it never makes an agent wait", () => {
    expect(canary).toMatch(/fullsuite_lock_acquire 0/);
  });

  it("the canary installs its dependencies BEFORE taking the lock", () => {
    // Holding the box's one full-suite lock through a two-minute `npm ci` would
    // make working agents queue behind a background job.
    expect(canary.indexOf("npm ci")).toBeLessThan(canary.indexOf("fullsuite_lock_acquire 0"));
  });
});

describe("the Stop hook says WHICH tree and WHICH commit", () => {
  it("checks the session's worktree, not whatever branch the repo root sits on", () => {
    // The repo root sits on design/v2-visual-language with uncommitted changes.
    // Without this the hook type-checked that unrelated branch and reported its
    // ~21 errors as the session's work, every turn, in files nobody touched.
    // A gate that always fails is not a gate; it trains you to ignore it.
    expect(hook).toMatch(/SESSION_CWD=\$\(echo "\$INPUT" \| jq -r '\.cwd/);
    expect(hook).toMatch(/TARGET_DIR="\$SESSION_TOP"/);
    expect(hook).toMatch(/cd "\$TARGET_DIR"/);
  });

  it("still runs when HEAD is a merge commit, which lists no files", () => {
    // A clean tree whose HEAD is a forward-merge of origin/main made the gate
    // exit 0 in silence. That is the worst moment to skip: forward-merging main
    // is the ONE thing that keeps the local gate as strong as the CI it
    // replaced, because a stale branch can be green while main has since added
    // a test it breaks.
    expect(hook).toMatch(/git rev-parse -q --verify HEAD\^2/);
  });

  it("names the branch, the short SHA and whether the tree is dirty", () => {
    // Differing test counts between this hook and an agent's gate are two
    // different trees, not a regression — and a branch name alone cannot say so.
    expect(hook).toMatch(/CHECKED_SHA=\$\(git rev-parse --short HEAD/);
    expect(hook).toMatch(/CHECKED_DIRTY="\+dirty"/);
    expect(hook).toMatch(/\[\$CHECKED_TREE\]/);
  });
});

describe("the canary is self-contained", () => {
  it("works from its own clone under /private/tmp, never the developer checkout", () => {
    // macOS TCC refuses a LaunchAgent permission to ENUMERATE ~/Documents, so
    // every git call against the developer checkout died with `fatal: Unable to
    // read current working directory: Operation not permitted`. Proven by real
    // launchd invocation. Owning the clone also survives the main checkout
    // sitting on another branch, and a temporary worktree being deleted.
    expect(canary).toMatch(/STATE_DIR="\$\{CANARY_STATE_DIR:-\/private\/tmp\//);
    expect(canary).toMatch(/git clone --quiet "\$ORIGIN" "\$WT"/);
    expect(canary).not.toMatch(/git worktree add/);
  });

  it("launchd runs a self-updating COPY, not a path that can disappear", () => {
    // A plist pointing at a temporary worktree, or at a branch that does not
    // carry this script, would ENOENT itself into silence.
    expect(canary).toMatch(/<string>\$STATE_DIR\/bin\/main-canary\.sh<\/string>/);
    expect(canary).toMatch(/CANARY_ORIGIN<\/key><string>\$ORIGIN<\/string>/);
    // Refreshed with mv, never cp: bash reads its own script incrementally, so
    // truncating it in place mid-tick corrupts the running process.
    expect(canary).toMatch(/mv -f "\$STATE_DIR\/bin\/\.\$f\.new"/);
  });

  it("reports the commit it tested and a real verdict, with no `|| true` anywhere", () => {
    expect(canary).toMatch(/"commit": "\$SHA"/);
    // Executable lines only — the comments deliberately name the anti-pattern.
    const masked = (src: string) =>
      src.split("\n").filter((l) => l.includes("|| true") && !/^\s*#/.test(l));
    expect(masked(canary)).toEqual([]);
    expect(masked(hook)).toEqual([]);
  });
});

describe("verdict: a teardown error is not a red suite", () => {
  // Exercises the real bash, not a re-implementation of it.
  const verdict = (vars: Record<string, string>) =>
    execFileSync(
      "bash",
      [
        "-c",
        `source scripts/fullsuite.sh
         ${Object.entries(vars)
           .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
           .join("\n")}
         fullsuite_verdict`,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();

  it("clean run exits pass", () => {
    expect(
      verdict({
        FULLSUITE_SUMMARY: " Tests  28097 passed | 25 skipped (28122)",
        FULLSUITE_EXIT: "0",
      }),
    ).toBe("pass");
  });

  it("zero failed tests but exit 1 with an Errors line is a teardown error, not a failure", () => {
    // #745, and the live suspect fac479b2: a 4-second toast auto-dismiss timer
    // firing after teardown. Paging someone for a timer is the thing to avoid.
    expect(
      verdict({
        FULLSUITE_SUMMARY: " Tests  28097 passed | 25 skipped (28122)",
        FULLSUITE_ERRORS_LINE: " Errors  1 error",
        FULLSUITE_EXIT: "1",
      }),
    ).toBe("teardown");
  });

  it("a real failed count is a failure even though the Errors line is absent", () => {
    expect(
      verdict({
        FULLSUITE_SUMMARY: " Tests  1 failed | 28097 passed | 25 skipped (28123)",
        FULLSUITE_EXIT: "1",
      }),
    ).toBe("fail");
  });

  it("a FAIL file with no parsable failed count is still a failure", () => {
    expect(
      verdict({
        FULLSUITE_SUMMARY: " Tests  28097 passed (28097)",
        FULLSUITE_FAILED_FILES: "__tests__/whatever.test.ts",
        FULLSUITE_EXIT: "1",
      }),
    ).toBe("fail");
  });

  it("reads a COLOURISED summary line — vitest colourises with no TTY", () => {
    // The canary's first real launchd run reported `crash` on a suite where
    // 29818 tests passed and vitest exited 0, because the summary arrived as
    // `\x1b[2m      Tests \x1b[22m ...` and `^ *Tests` never matched it.
    const esc = String.fromCharCode(27);
    expect(
      verdict({
        FULLSUITE_SUMMARY: `${esc}[2m      Tests ${esc}[22m ${esc}[1m${esc}[32m29818 passed${esc}[39m${esc}[22m`,
        FULLSUITE_EXIT: "0",
      }),
    ).toBe("pass");
    expect(
      verdict({
        FULLSUITE_SUMMARY: `${esc}[2m      Tests ${esc}[22m ${esc}[1m${esc}[31m2 failed${esc}[39m | 29816 passed`,
        FULLSUITE_EXIT: "1",
      }),
    ).toBe("fail");
  });

  it("strips ANSI before parsing, and asks vitest not to colourise at all", () => {
    expect(lib).toMatch(/fullsuite_strip_ansi/);
    expect(lib).toMatch(/NO_COLOR=1 FORCE_COLOR=0/);
  });

  it("no summary at all is a crash, never a pass", () => {
    expect(verdict({ FULLSUITE_EXIT: "1" })).toBe("crash");
  });
});
