#!/bin/bash
# Post-merge full-suite canary for `main`.
#
# WHY THIS EXISTS
# GitHub Actions is off for PRs (owner decision, 2026-07-25 — Actions minutes are
# metered on this private repo), so the gate is local. Because only ONE full suite
# may run at a time on this box, agents under load correctly run SCOPED suites —
# and a scoped run by definition never contains the file a change breaks somewhere
# else. So nothing ran the full suite on the MERGED head, and a red `main` sat
# there. It has already cost two full agent runs in one night, because every agent
# that touches main afterwards must first disprove that the red is theirs.
#
# This watches main AFTER merge. ship-agent gates a branch BEFORE merge; they are
# adjacent, not the same job, and this deliberately does not touch it.
#
# WHAT ONE TICK DOES:
#   1. fetch origin/main in its OWN clone. Unchanged since the last run? exit 0,
#      costing one fetch. That is why "every 10 minutes" is genuinely cheap.
#   2. Check out that exact SHA, with a full `npm ci` when the lockfile moved — a
#      partial install resolves up to a parent repo's node_modules and turns tsc
#      green while hiding real errors.
#   3. THEN take /private/tmp/ripple-fullsuite.lock NON-BLOCKING and run
#      `tsc --noEmit` plus the full suite under it. Held by an agent? exit 0 and
#      try next tick — main is still untested then, so the work is deferred, never
#      dropped. The canary is the lowest-priority thing on this machine, which is
#      also why the install happens OUTSIDE the lock.
#   4. Judge it on a real exit code, never `|| true`. `Errors N` with ZERO failed
#      tests is a TEARDOWN error, not a failure, and never pages anyone.
#   5. If tests genuinely failed, re-run those files ALONE before crying wolf.
#      All pass alone => CPU starvation, reported as `flaky`, not as a red main.
#   6. Write status.json NAMING THE COMMIT IT TESTED, and notify on a real red.
#
# ⚠️ IT OWNS ITS OWN CLONE UNDER /private/tmp AND MUST STAY THAT WAY.
# macOS TCC refuses a LaunchAgent permission to enumerate ~/Documents, so any git
# operation against the developer checkout dies with `fatal: Unable to read
# current working directory: Operation not permitted`. Measured by invocation, not
# assumed. Owning its clone also means it does not care that the main checkout
# sits on design/v2-visual-language, and does not break when a temporary worktree
# is deleted.
#
# Usage:
#   scripts/main-canary.sh            run one tick (what launchd calls)
#   scripts/main-canary.sh status     print the last verdict
#   scripts/main-canary.sh install    install/replace the launchd timer
#   scripts/main-canary.sh uninstall  remove it
set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/fullsuite.sh"

STATE_DIR="${CANARY_STATE_DIR:-/private/tmp/ripple-main-canary}"
WT="$STATE_DIR/wt"
STATUS="$STATE_DIR/status.json"
LOG="$STATE_DIR/canary.log"
LAST_SHA_FILE="$STATE_DIR/last-tested-sha"
LOCK_HASH_FILE="$STATE_DIR/installed-lock-hash"
PLIST_LABEL="com.rippleugc.main-canary"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"

log() { echo "[canary $(date -u +%FT%TZ)] $*" | tee -a "$LOG" >&2; }

if [ "$1" = "status" ]; then
  [ -f "$STATUS" ] && cat "$STATUS" || echo '{"verdict":"never-run"}'
  exit 0
fi

# ── install / uninstall ─────────────────────────────────────────────────────
if [ "$1" = "install" ] || [ "$1" = "uninstall" ]; then
  launchctl bootout "gui/$UID/$PLIST_LABEL" 2>/dev/null
  rm -f "$PLIST_PATH"
  if [ "$1" = "uninstall" ]; then echo "uninstalled $PLIST_LABEL"; exit 0; fi

  # Resolved HERE, from the checkout you are installing from, because this shell
  # can read it and the LaunchAgent cannot.
  ORIGIN="${CANARY_ORIGIN:-$(git -C "$SCRIPT_DIR" remote get-url origin)}"
  [ -n "$ORIGIN" ] || { echo "cannot resolve the origin remote to clone from" >&2; exit 1; }

  mkdir -p "$HOME/Library/LaunchAgents" "$STATE_DIR/bin"
  # launchd runs a COPY under $STATE_DIR/bin, not this checkout: the main checkout
  # sits on design/v2-visual-language and a temporary worktree gets deleted, so a
  # plist pointing at either would ENOENT itself into silence — the way several
  # "hardened" fixes in this repo were later found dead. Each tick refreshes that
  # copy from the origin/main tree it just tested, so the timer self-updates.
  cp "$SCRIPT_DIR/fullsuite.sh" "$SCRIPT_DIR/main-canary.sh" "$STATE_DIR/bin/"
  chmod +x "$STATE_DIR/bin/main-canary.sh"

  # StartInterval, not a calendar: a tick that finds main unmoved costs one fetch.
  cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$PLIST_LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$STATE_DIR/bin/main-canary.sh</string></array>
  <key>WorkingDirectory</key><string>/private/tmp</string>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><false/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$STATE_DIR/launchd.out</string>
  <key>StandardErrorPath</key><string>$STATE_DIR/launchd.err</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>CANARY_ORIGIN</key><string>$ORIGIN</string>
  </dict>
</dict></plist>
PLIST
  plutil -lint "$PLIST_PATH" || exit 1
  launchctl bootstrap "gui/$UID" "$PLIST_PATH" || exit 1
  launchctl print "gui/$UID/$PLIST_LABEL" >/dev/null || exit 1
  echo "installed $PLIST_LABEL (every 600s) -> $STATE_DIR/bin/main-canary.sh"
  echo "  clone: $WT  origin: $ORIGIN"
  exit 0
fi

# ── one tick ────────────────────────────────────────────────────────────────
cd /private/tmp 2>/dev/null || cd / || exit 1
mkdir -p "$STATE_DIR"

ORIGIN="${CANARY_ORIGIN:-}"
if [ ! -d "$WT/.git" ]; then
  [ -n "$ORIGIN" ] || { log "no clone at $WT and no CANARY_ORIGIN — run: main-canary.sh install"; exit 1; }
  log "cloning $ORIGIN into $WT (first run)"
  git clone --quiet "$ORIGIN" "$WT" || { log "clone FAILED"; exit 1; }
fi

git -C "$WT" fetch --quiet origin main || { log "fetch failed"; exit 1; }
SHA=$(git -C "$WT" rev-parse origin/main) || exit 1
[ "$SHA" = "$(cat "$LAST_SHA_FILE" 2>/dev/null)" ] && exit 0

log "origin/main moved to ${SHA:0:9} (load $(fullsuite_load_average)) — preparing tree"
START=$(date +%s)
git -C "$WT" checkout --quiet --detach "$SHA" || { log "checkout failed"; exit 1; }
cd "$WT" || exit 1

LOCK_HASH=$(shasum -a 256 package-lock.json | awk '{print $1}')
if [ ! -d "$WT/node_modules/vitest" ] || [ "$LOCK_HASH" != "$(cat "$LOCK_HASH_FILE" 2>/dev/null)" ]; then
  log "npm ci (lockfile moved or node_modules missing)"
  npm ci >>"$LOG" 2>&1 || { log "npm ci FAILED"; exit 1; }
  echo "$LOCK_HASH" > "$LOCK_HASH_FILE"
fi

FULLSUITE_LOCK_OWNER="main-canary"
if ! fullsuite_lock_acquire 0; then
  log "fullsuite lock held by an agent — deferring ${SHA:0:9} to the next tick"
  exit 0
fi

NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit > "$STATE_DIR/tsc.out" 2>&1
TSC_EXIT=$?

if [ "$TSC_EXIT" -ne 0 ]; then
  VERDICT="typecheck"
else
  fullsuite_run
  VERDICT=$(fullsuite_verdict)
  if [ "$VERDICT" = "fail" ]; then
    # Do not cry wolf. The same file that "failed" at load 47 passed 3/3 alone.
    log "red on ${SHA:0:9} — re-running the named files alone to rule out starvation"
    VERDICT=$(fullsuite_recheck_failed_alone "$FULLSUITE_FAILED_FILES")
  fi
  echo "$FULLSUITE_OUTPUT" > "$STATE_DIR/vitest.out"
fi

ELAPSED=$(($(date +%s) - START))
echo "$SHA" > "$LAST_SHA_FILE"

FAILED_FILES_JSON=$(echo "$FULLSUITE_FAILED_FILES" | grep -v '^$' | \
  awk 'BEGIN{ORS=""} {printf "%s\"%s\"", (NR>1?",":""), $0}')
cat > "$STATUS" <<JSON
{
  "verdict": "$VERDICT",
  "commit": "$SHA",
  "subject": $(git -C "$WT" log -1 --pretty=%s | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/'),
  "ref": "origin/main",
  "clone": "$WT",
  "testedAt": "$(date -u +%FT%TZ)",
  "elapsedSeconds": $ELAPSED,
  "loadAverage": "$(fullsuite_load_average)",
  "tscExit": $TSC_EXIT,
  "vitestExit": ${FULLSUITE_EXIT:-null},
  "testsLine": "$(echo "$FULLSUITE_SUMMARY" | sed 's/"/\\"/g; s/^ *//')",
  "errorsLine": "$(echo "$FULLSUITE_ERRORS_LINE" | sed 's/"/\\"/g; s/^ *//')",
  "failedFiles": [$FAILED_FILES_JSON]
}
JSON

case "$VERDICT" in
  pass)
    log "main ${SHA:0:9} GREEN — ${FULLSUITE_SUMMARY# } (${ELAPSED}s)" ;;
  teardown)
    # vitest exit 1 with ZERO failed tests: an unhandled rejection after the tests
    # finished (#745, live suspect fac479b2 — a 4s toast auto-dismiss timer firing
    # past teardown). Real, worth fixing, never worth paging anyone at 3am.
    log "main ${SHA:0:9} TEARDOWN error, 0 tests failed — not a regression. ${FULLSUITE_ERRORS_LINE# }" ;;
  flaky)
    log "main ${SHA:0:9} failed in the full run but every named file passes ALONE at load $(fullsuite_load_average) — CPU starvation, not a regression: $(echo "$FULLSUITE_FAILED_FILES" | tr '\n' ' ')" ;;
  typecheck|fail|crash)
    log "main ${SHA:0:9} is RED ($VERDICT). See $STATUS"
    osascript -e "display notification \"main ${SHA:0:9} is red ($VERDICT)\" with title \"RippleUGC canary\"" 2>/dev/null ;;
esac

# Refresh the copy launchd runs, from the origin/main tree just tested. `mv`,
# never `cp`: bash reads its script incrementally, so truncating this file in
# place while it is executing corrupts the running tick.
if [ -d "$STATE_DIR/bin" ]; then
  for f in fullsuite.sh main-canary.sh; do
    if [ -f "$WT/scripts/$f" ]; then
      cp "$WT/scripts/$f" "$STATE_DIR/bin/.$f.new" && chmod +x "$STATE_DIR/bin/.$f.new" &&
        mv -f "$STATE_DIR/bin/.$f.new" "$STATE_DIR/bin/$f"
    fi
  done
fi

# A real exit code, so launchd and any caller see the truth.
case "$VERDICT" in
  pass|teardown|flaky) exit 0 ;;
  *) exit 1 ;;
esac
