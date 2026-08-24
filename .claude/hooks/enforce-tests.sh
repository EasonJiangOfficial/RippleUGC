#!/bin/bash
# Stop hook: runs type checks + tests when source code has changed.
#
# Triggers (any of):
#   - Uncommitted .ts/.tsx changes in working tree
#   - Recently committed (last 5 commits) changes that haven't been verified
#
# Skips (silently exits 0):
#   - Stop hook already ran once this turn (prevents infinite loop)
#   - No code changes detected in working tree or recent commits
#   - User explicitly skipped via SKIP_TEST_HOOK=1 env var
#
# On failure: exits 2 → Claude is prompted to fix and try again.
# On success: prints a brief summary.

set -o pipefail

# Shared with scripts/main-canary.sh: the full-suite mutex, the verdict rules,
# and the starvation re-check. Resolved from THIS script's own location, not the
# tree being checked, so it works whatever worktree the session is in.
HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HOOK_DIR/../../scripts/fullsuite.sh"

INPUT=$(cat)
STOP_HOOK_ACTIVE=$(echo "$INPUT" | jq -r '.stop_hook_active // false')

# Prevent infinite loop on second attempt.
if [ "$STOP_HOOK_ACTIVE" = "true" ]; then
  exit 0
fi

# Manual escape hatch.
if [ "${SKIP_TEST_HOOK:-0}" = "1" ]; then
  echo "[hook] SKIP_TEST_HOOK=1 — skipping tests" >&2
  exit 0
fi

# ── Which tree do we check? ─────────────────────────────────────────────────
# `$CLAUDE_PROJECT_DIR` is the repo ROOT. When the session is working in a git
# worktree (`.claude/worktrees/*`), the root is a DIFFERENT branch — and this
# hook was type-checking that unrelated branch and reporting its errors as if
# they were the session's work.
#
# That is not hypothetical: with the root on `design/v2-visual-language` and
# `node_modules/.prisma/client` generated from the V2 worktree's schema (which
# deleted `autoWarmup`/`vaWarmupTask`), the root cannot compile — ~21 errors,
# every turn, in files nobody touched, while the worktree being worked in was
# clean. A gate that always fails is not a gate; it trains you to ignore it.
#
# So: prefer the tree the SESSION is in, but only when it provably belongs to
# THIS repository. Every worktree of a repo shares one git common dir, so
# comparing that is an exact test — a cwd somewhere else on disk (or an absent
# `.cwd`) falls back to `$CLAUDE_PROJECT_DIR`, i.e. the old behaviour.
# ⚠️ ALWAYS the worktree TOPLEVEL, never the session's cwd verbatim. A session
# sitting in a nested directory (say `<worktree>/components/posts`) would
# otherwise make the gate run there — and `tsc --noEmit` in a directory with no
# tsconfig.json exits 0 having compiled NOTHING. Measured, not assumed: it
# prints nothing and returns 0. That is a silent green, which is strictly worse
# than the false red this whole change set out to fix. `git status --porcelain`
# would likewise only see that subtree, and vitest source guards resolve paths
# from process.cwd(), so a nested run fabricates failures.
git_common_dir() {
  ( cd "$1" 2>/dev/null || exit 1
    git rev-parse --path-format=absolute --git-common-dir 2>/dev/null ) || return 1
}
git_toplevel() {
  ( cd "$1" 2>/dev/null || exit 1
    git rev-parse --show-toplevel 2>/dev/null ) || return 1
}

SESSION_CWD=$(echo "$INPUT" | jq -r '.cwd // empty')
TARGET_DIR="$CLAUDE_PROJECT_DIR"
if [ -n "$SESSION_CWD" ] && [ -d "$SESSION_CWD" ]; then
  SESSION_COMMON=$(git_common_dir "$SESSION_CWD")
  PROJECT_COMMON=$(git_common_dir "$CLAUDE_PROJECT_DIR")
  SESSION_TOP=$(git_toplevel "$SESSION_CWD")
  if [ -n "$SESSION_COMMON" ] && [ "$SESSION_COMMON" = "$PROJECT_COMMON" ] &&
     [ -n "$SESSION_TOP" ] && [ -f "$SESSION_TOP/tsconfig.json" ]; then
    # The tsconfig check is belt-and-braces: if a tree somehow has no config,
    # fall back rather than run a compile that can only pass vacuously.
    TARGET_DIR="$SESSION_TOP"
  fi
fi

cd "$TARGET_DIR" || exit 0

# Name the tree in every message below. The failure this fixes was invisible
# precisely because the output never said which branch it was talking about.
CHECKED_TREE=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "?")
CHECKED_SHA=$(git rev-parse --short HEAD 2>/dev/null || echo "?")
CHECKED_DIRTY=""
[ -n "$(git status --porcelain 2>/dev/null | head -1)" ] && CHECKED_DIRTY="+dirty"
CHECKED_TREE="$CHECKED_TREE $CHECKED_SHA$CHECKED_DIRTY"
if [ "$TARGET_DIR" != "$CLAUDE_PROJECT_DIR" ]; then
  CHECKED_TREE="$CHECKED_TREE @ ${TARGET_DIR##*/}"
fi

# ── Detect code changes ─────────────────────────────────────────────────────
# Look at uncommitted code first, then recently-pushed commits.
UNCOMMITTED_CODE=$(git status --porcelain 2>/dev/null | \
  grep -E '\.(ts|tsx|js|jsx|prisma)$' | head -1)

# Did this session likely make code changes? If not, skip silently.
if [ -z "$UNCOMMITTED_CODE" ]; then
  # Also check if the most recent commit touched code (could be the session's work).
  RECENT_CODE=$(git log -1 --name-only --pretty=format: 2>/dev/null | \
    grep -E '\.(ts|tsx|js|jsx|prisma)$' | head -1)
  # ⚠️ A MERGE COMMIT LISTS NO FILES. `git log -1 --name-only` prints nothing for
  # one, so a clean tree whose HEAD is a merge made this gate exit 0 in silence —
  # measured, not theorised. That is the worst possible moment to skip: the repo
  # CLAUDE.md names forward-merging origin/main as the ONE thing that keeps the
  # local gate as strong as the CI it replaced, because a stale branch can be
  # green on its own while main has since added a test it breaks. Always run on
  # a merge.
  if [ -z "$RECENT_CODE" ] && git rev-parse -q --verify HEAD^2 >/dev/null 2>&1; then
    RECENT_CODE="<merge commit>"
  fi
  if [ -z "$RECENT_CODE" ]; then
    exit 0
  fi
fi

echo "[hook] Code changed in [$CHECKED_TREE] — running type-check + tests..." >&2
START=$(date +%s)

# ── 1. Type check (fast, fail early) ─────────────────────────────────────────
# NODE_OPTIONS is not optional: tsc exhausts Node's default heap (~2GB) on a
# project this size and dies before reporting anything, which reads as a pass
# here rather than a failure. Scoped to this step only — vitest forks a worker
# pool and a 5GB ceiling PER WORKER would exhaust the machine. See ## CI in
# the repo CLAUDE.md.
TYPECHECK_OUTPUT=$(NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit 2>&1)
TYPECHECK_EXIT=$?

# Filter out known pre-existing test-file type errors that we tolerate.
RELEVANT_ERRORS=$(echo "$TYPECHECK_OUTPUT" | \
  grep -v "avatar-upload.test\|pay-cycle-edge-cases.test" | \
  grep -E "error TS")

if [ -n "$RELEVANT_ERRORS" ]; then
  echo "" >&2
  echo "❌ TypeScript errors found in [$CHECKED_TREE]:" >&2
  echo "$RELEVANT_ERRORS" | head -20 >&2
  echo "" >&2
  echo "Fix the TypeScript errors before finishing. (Run: npx tsc --noEmit)" >&2
  exit 2
fi

# ── 2. Test suite ────────────────────────────────────────────────────────────
# IMPORTANT: vitest exits non-zero on unhandled-rejection *noise* (e.g. the
# intentional pollContainerStatus rejections in lib/posting/__tests__/
# instagram.test.ts) even when 0 tests actually fail. Treating exit code as the
# failure signal therefore produces a false "❌ Tests failed". Instead, parse
# vitest's real result: the "Tests" summary line and the "FAIL" file list.
# A run only fails if it reports "N failed" with N > 0, lists a failing test
# file, or never produced a summary at all (a genuine crash / config error).
# Invoked directly rather than through `npm test -- --run`: the `test` script is
# already `vitest run`, so that form expanded to `vitest run --run`. The
# NODE_OPTIONS pair matches the invocation the repo CLAUDE.md documents as
# mandatory — webstorage off, and a raised heap. Never scope this to a glob:
# scoped runs merged red twice (#721, #728) by skipping suites that import the
# changed module.
# ⚠️ ONE FULL SUITE AT A TIME. Until 2026-08-24 this hook ran the suite with no
# regard for what else was on the box, and that MANUFACTURED FALSE REDS: at
# 01:03 it reported `Tests 1 failed | 28097 passed`, and the single named file
# passed 3 of 3 in 1.05 seconds run alone, same tree, same commit, at load
# 47.41. A false red costs a real investigation every time and is
# indistinguishable from the true red this gate exists to catch.
#
# So it QUEUES rather than competes. Queuing beats skipping: skipping loses
# coverage, and this hook is the only thing that runs the suite before work is
# called done. The wait is bounded so the gate cannot hang forever behind a
# wedged lock; if it times out we still run, and say so.
FULLSUITE_LOCK_OWNER="stop-hook:$CHECKED_TREE"
CONTENDED=0
if fullsuite_lock_acquire "${FULLSUITE_LOCK_WAIT:-1500}"; then
  [ "$FULLSUITE_LOCK_WAITED" -gt 0 ] &&
    echo "[hook] waited ${FULLSUITE_LOCK_WAITED}s for the full-suite lock" >&2
else
  CONTENDED=1
  echo "[hook] ⚠️  full-suite lock still held after ${FULLSUITE_LOCK_WAITED}s — running anyway, under contention" >&2
fi

fullsuite_run
TEST_EXIT=$FULLSUITE_EXIT
TEST_SUMMARY=$FULLSUITE_SUMMARY
VERDICT=$(fullsuite_verdict)

# A red under load is not evidence. Re-run only the named files, alone. If they
# all pass alone it was CPU starvation, not a regression — that is the manual
# disproof that has burned two full agent runs on this repo.
if [ "$VERDICT" = "fail" ]; then
  echo "[hook] red — re-running the failing files alone to rule out CPU starvation (load $(fullsuite_load_average))..." >&2
  VERDICT=$(fullsuite_recheck_failed_alone "$FULLSUITE_FAILED_FILES")
fi

fullsuite_lock_release

if [ "$VERDICT" = "fail" ] || [ "$VERDICT" = "crash" ]; then
  echo "" >&2
  echo "❌ Tests failed in [$CHECKED_TREE]. Summary: ${TEST_SUMMARY:-<no summary — vitest crashed>}" >&2
  echo "" >&2
  if [ -n "$FULLSUITE_FAILED_FILES" ]; then
    echo "Failing test files (each re-checked ALONE and still failing):" >&2
    echo "$FULLSUITE_FAILED_FILES" >&2
    echo "" >&2
  fi
  echo "Fix the failures before finishing. (Run: NODE_OPTIONS=\"--no-experimental-webstorage --max-old-space-size=5120\" npx vitest run)" >&2
  exit 2
fi

ELAPSED=$(($(date +%s) - START))
case "$VERDICT" in
  flaky)
    # Failed in the full run, passes alone. Report it, do NOT block on it.
    echo "[hook] ⚠️  [$CHECKED_TREE] $TEST_SUMMARY — but every failing file PASSES ALONE at load $(fullsuite_load_average). CPU starvation, not a regression: $(echo "$FULLSUITE_FAILED_FILES" | tr '\n' ' ')(${ELAPSED}s)" >&2 ;;
  teardown)
    # vitest exits 1 on an unhandled rejection AFTER the tests, with ZERO failed
    # tests (#745; live suspect fac479b2, a 4s toast timer firing past teardown).
    echo "[hook] ✅ [$CHECKED_TREE] type-check clean + $TEST_SUMMARY (${ELAPSED}s) — 0 test failures. vitest exit $TEST_EXIT is a TEARDOWN error, not a failure: ${FULLSUITE_ERRORS_LINE# }" >&2 ;;
  *)
    NOTE=""
    [ "$CONTENDED" = "1" ] && NOTE=" (ran under lock contention)"
    echo "[hook] ✅ [$CHECKED_TREE] type-check clean + $TEST_SUMMARY (${ELAPSED}s)$NOTE" >&2 ;;
esac
exit 0
