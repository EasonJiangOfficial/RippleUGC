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
TEST_OUTPUT=$(NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run 2>&1)
TEST_EXIT=$?

# The vitest test-count line, e.g.:
#   "Tests  3 failed | 2061 passed | 17 skipped (2081)"  → has a failed count
#   "Tests  2064 passed | 17 skipped (2081)"             → 0 failed
TEST_SUMMARY=$(echo "$TEST_OUTPUT" | grep -E "^ *Tests +[0-9]" | tail -1)

# Pull the integer immediately before the word "failed" on that line.
# Empty when the summary has no "failed" token (i.e. 0 tests failed).
FAILED_COUNT=$(echo "$TEST_SUMMARY" | grep -oE "[0-9]+ failed" | grep -oE "^[0-9]+" | head -1)

# Vitest prints "FAIL <file>" / " FAIL <file>" for each failing test file.
FAILED_LINES=$(echo "$TEST_OUTPUT" | grep -E "^ *FAIL " | head -10)

TESTS_FAILED=0
# Real failure 1: vitest reported one or more failed tests.
if [ -n "$FAILED_COUNT" ] && [ "$FAILED_COUNT" -gt 0 ] 2>/dev/null; then
  TESTS_FAILED=1
fi
# Real failure 2: a test file is listed as FAIL.
if [ -n "$FAILED_LINES" ]; then
  TESTS_FAILED=1
fi
# Real failure 3: vitest never produced a summary line — it crashed before
# running tests (config error, import failure, etc.). A non-zero exit with no
# summary is a genuine failure, not unhandled-rejection noise.
if [ -z "$TEST_SUMMARY" ] && [ "$TEST_EXIT" -ne 0 ]; then
  TESTS_FAILED=1
fi

if [ "$TESTS_FAILED" -ne 0 ]; then
  echo "" >&2
  echo "❌ Tests failed in [$CHECKED_TREE]. Summary: ${TEST_SUMMARY:-<no summary — vitest crashed>}" >&2
  echo "" >&2
  if [ -n "$FAILED_LINES" ]; then
    echo "Failing test files:" >&2
    echo "$FAILED_LINES" >&2
    echo "" >&2
  fi
  echo "Fix the failures before finishing. (Run: NODE_OPTIONS=\"--no-experimental-webstorage --max-old-space-size=5120\" npx vitest run)" >&2
  exit 2
fi

ELAPSED=$(($(date +%s) - START))
if [ "$TEST_EXIT" -ne 0 ]; then
  echo "[hook] ✅ [$CHECKED_TREE] type-check clean + $TEST_SUMMARY (${ELAPSED}s) — 0 test failures (vitest exit $TEST_EXIT was unhandled-rejection noise, not a test failure)" >&2
else
  echo "[hook] ✅ [$CHECKED_TREE] type-check clean + $TEST_SUMMARY (${ELAPSED}s)" >&2
fi
exit 0
