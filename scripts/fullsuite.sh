#!/bin/bash
# Shared helpers for anything that runs the FULL vitest suite on this machine.
#
# Sourced by:
#   .claude/hooks/enforce-tests.sh   (Stop gate — the session's own tree)
#   scripts/main-canary.sh           (post-merge canary — origin/main's tree)
#
# It exists because those two ran the same suite with two different, drifting
# copies of the same three rules:
#   1. ONE full suite at a time on this box. Four concurrent runs put a 16-core
#      machine at load 270; five legitimate agents put it at 47 and starved a
#      3-test component file into a FALSE red at 01:03 on 2026-08-24.
#   2. vitest's EXIT CODE is not the failure signal. It exits 1 on unhandled
#      rejection noise after teardown with ZERO failed tests (#745). The "Tests"
#      summary line is the signal; the exit code alone pages someone for a timer.
#   3. A red under load is not evidence. Re-run the named files ALONE before
#      calling it a regression — that is the manual step that has burned two
#      full agent runs, and it is fifteen lines.

FULLSUITE_LOCK="${FULLSUITE_LOCK:-/private/tmp/ripple-fullsuite.lock}"
FULLSUITE_NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120"

# ── The mutex ───────────────────────────────────────────────────────────────
# `mkdir` is the atomic primitive every agent on this box already uses by hand
# (HANDOFF.md). Do not "improve" it into flock: agents take it from prose, and
# a lock only works if every taker uses the same one.
#
# fullsuite_lock_acquire <max_wait_seconds>
#   0 = acquired (a trap to release it is armed)
#   1 = gave up / would have had to wait
# Pass 0 for a NON-BLOCKING attempt: that is what the canary uses, so it can
# never make an agent wait on a background job.
FULLSUITE_LOCK_HELD=0
FULLSUITE_LOCK_WAITED=0
FULLSUITE_LOCK_RECEIPT=""
FULLSUITE_LOCK_PID=""
FULLSUITE_LOCK_SUBSHELL=""

fullsuite_lock_release() {
  if [ "$FULLSUITE_LOCK_HELD" = "1" ]; then
    # A shell can outlive a manually released/reacquired directory. Its local
    # HELD flag is not ownership: only its exact acquisition receipt is.
    # Subshells inherit variables but must not release their parent's lease.
    if [ "${BASHPID:-$$}" = "$FULLSUITE_LOCK_PID" ] &&
       [ "${BASH_SUBSHELL:-0}" = "$FULLSUITE_LOCK_SUBSHELL" ] &&
       [ -n "$FULLSUITE_LOCK_RECEIPT" ] &&
       [ "$(cat "$FULLSUITE_LOCK.owner" 2>/dev/null)" = "$FULLSUITE_LOCK_RECEIPT" ]; then
      rm -f "$FULLSUITE_LOCK.owner" 2>/dev/null
      rmdir "$FULLSUITE_LOCK" 2>/dev/null
    fi
    FULLSUITE_LOCK_HELD=0
    FULLSUITE_LOCK_RECEIPT=""
  fi
}

fullsuite_lock_acquire() {
  local max_wait="${1:-900}" waited=0
  while true; do
    if mkdir "$FULLSUITE_LOCK" 2>/dev/null; then
      FULLSUITE_LOCK_HELD=1
      FULLSUITE_LOCK_WAITED=$waited
      # Release on every exit path, including a kill. A leaked lock wedges every
      # other agent on the box, so this trap is the whole reason to use a helper.
      trap fullsuite_lock_release EXIT INT TERM
      # ⚠️ SIBLING file, never inside the lock dir. Release is `rmdir`, which
      # fails on a non-empty directory — writing the owner INSIDE leaked the
      # lock permanently and wedged every other agent on the box. Measured, not
      # theorised: it happened on the first run of this helper. Agents also take
      # this lock by hand with mkdir/rmdir (HANDOFF.md), so the directory has to
      # stay empty for them too.
      FULLSUITE_LOCK_PID="${BASHPID:-$$}"
      FULLSUITE_LOCK_SUBSHELL="${BASH_SUBSHELL:-0}"
      FULLSUITE_LOCK_RECEIPT="$FULLSUITE_LOCK_PID $(date -u +%FT%TZ) ${FULLSUITE_LOCK_OWNER:-unknown} token=$RANDOM-$RANDOM-$RANDOM"
      if ! printf '%s\n' "$FULLSUITE_LOCK_RECEIPT" > "$FULLSUITE_LOCK.owner" 2>/dev/null; then
        # No receipt means we cannot safely arm cleanup ownership. Fail closed
        # rather than running a suite with an unverifiable lock.
        rmdir "$FULLSUITE_LOCK" 2>/dev/null
        FULLSUITE_LOCK_HELD=0
        FULLSUITE_LOCK_RECEIPT=""
        return 1
      fi
      return 0
    fi
    # ⚠️ A PLAIN FILE HERE IS NEVER A VALID LOCK, AND IT WEDGES EVERY TAKER
    # FOREVER. The protocol is mkdir/rmdir, so only a DIRECTORY can be held:
    # `mkdir` can never succeed against a regular file, and no release path
    # (`rmdir`) ever removes one. So the wait always runs to its full ceiling
    # and then the caller runs unlocked, which is the opposite of the point.
    # This happens when a taker hand-rolls the lock with `touch` instead of
    # `mkdir` — HANDOFF.md tells agents to take it by hand, and one used the
    # wrong primitive on 2026-09-01, blocking several agents for 1500s each.
    # Self-heal instead of waiting out a lock that nobody holds. Only skip the
    # wait if the file is genuinely gone, so a failed `rm` still backs off.
    if [ -e "$FULLSUITE_LOCK" ] && [ ! -d "$FULLSUITE_LOCK" ]; then
      if rm -f "$FULLSUITE_LOCK" 2>/dev/null && [ ! -e "$FULLSUITE_LOCK" ]; then
        continue
      fi
    fi
    [ "$waited" -ge "$max_wait" ] && { FULLSUITE_LOCK_WAITED=$waited; return 1; }
    sleep 5
    waited=$((waited + 5))
  done
}

# ── Running and judging the suite ───────────────────────────────────────────
# Sets: FULLSUITE_OUTPUT FULLSUITE_EXIT FULLSUITE_SUMMARY FULLSUITE_FAILED_COUNT
#       FULLSUITE_FAILED_FILES FULLSUITE_ERRORS_LINE
# ⚠️ STRIP ANSI BEFORE PARSING ANYTHING.
# vitest colourises even with no TTY, so the summary line arrives as
# `ESC[2m      Tests ESC[22m ESC[1mESC[32m29818 passed...`. A `^ *Tests` grep
# misses it completely, the run looks like it produced no summary at all, and
# the verdict comes back `crash` on a suite where 29818 tests passed and vitest
# exited 0. That is exactly the silent-uselessness this gate exists to prevent,
# and the canary's first real end-to-end run found it in itself.
fullsuite_strip_ansi() { sed -E $'s/\033\[[0-9;]*[A-Za-z]//g'; }

fullsuite_run() {
  FULLSUITE_OUTPUT=$(NO_COLOR=1 FORCE_COLOR=0 NODE_OPTIONS="$FULLSUITE_NODE_OPTIONS" npx vitest run 2>&1)
  FULLSUITE_EXIT=$?
  FULLSUITE_OUTPUT=$(printf '%s\n' "$FULLSUITE_OUTPUT" | fullsuite_strip_ansi)
  FULLSUITE_SUMMARY=$(echo "$FULLSUITE_OUTPUT" | grep -E "^ *Tests +[0-9]" | tail -1)
  FULLSUITE_ERRORS_LINE=$(echo "$FULLSUITE_OUTPUT" | grep -E "^ *Errors +[0-9]" | tail -1)
  FULLSUITE_FAILED_COUNT=$(echo "$FULLSUITE_SUMMARY" | grep -oE "[0-9]+ failed" | grep -oE "^[0-9]+" | head -1)
  FULLSUITE_FAILED_FILES=$(echo "$FULLSUITE_OUTPUT" | grep -E "^ *FAIL " | sed -E 's/^ *FAIL +//' | awk '{print $1}' | sort -u)
}

# fullsuite_verdict → echoes one of:
#   pass     — 0 failed tests, no FAIL file, and vitest exited 0
#   teardown — 0 failed tests but a non-zero exit / an "Errors N" line.
#              An unhandled rejection AFTER the tests, e.g. a 4s toast
#              auto-dismiss timer firing past teardown (ticket fac479b2).
#              Worth fixing, never worth paging anyone at 3am.
#   fail     — vitest reported N>0 failed tests, or listed a FAIL file
#   crash    — no summary line at all and a non-zero exit: vitest never ran
#              (config error, bad import, missing node_modules)
fullsuite_verdict() {
  # Derived from the summary line here rather than trusted from a caller-set
  # variable: the summary IS the signal, and one parser means one behaviour.
  local failed summary
  summary=$(printf '%s\n' "$FULLSUITE_SUMMARY" | fullsuite_strip_ansi)
  failed=$(echo "$summary" | grep -oE "[0-9]+ failed" | grep -oE "^[0-9]+" | head -1)
  if [ -n "$failed" ] && [ "$failed" -gt 0 ] 2>/dev/null; then
    echo fail; return
  fi
  if [ -n "$FULLSUITE_FAILED_FILES" ]; then echo fail; return; fi
  if [ -z "$summary" ]; then
    [ "$FULLSUITE_EXIT" -ne 0 ] && { echo crash; return; }
    echo crash; return
  fi
  if [ "$FULLSUITE_EXIT" -ne 0 ] || [ -n "$FULLSUITE_ERRORS_LINE" ]; then
    echo teardown; return
  fi
  echo pass
}

# ── Starvation check ────────────────────────────────────────────────────────
# Re-run ONLY the files that failed, alone. If every one of them passes alone,
# the full-suite red was CPU starvation, not a regression — measured: the same
# 3-test file failed at load 47.41 in the full run and passed 3/3 in 1.05s
# alone, same tree, same commit.
# Echoes "flaky" if all named files pass alone, "fail" otherwise.
# Cheap because it only ever runs after a red.
fullsuite_recheck_failed_alone() {
  local files="$1" f out
  [ -z "$files" ] && { echo fail; return; }
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    out=$(NO_COLOR=1 FORCE_COLOR=0 NODE_OPTIONS="$FULLSUITE_NODE_OPTIONS" npx vitest run "$f" 2>&1)
    local rc=$?
    out=$(printf '%s\n' "$out" | fullsuite_strip_ansi)
    if [ "$rc" -ne 0 ] || echo "$out" | grep -qE "^ *Tests +.*[0-9]+ failed"; then
      echo fail; return
    fi
  done <<< "$files"
  echo flaky
}

fullsuite_load_average() {
  uptime | sed -E 's/.*load averages?: *//' | awk '{print $1}' | tr -d ','
}
