#!/usr/bin/env bash
# Stop ONE lane's processes.
#
#   scripts/qa/infra/down.sh                # the default lane
#   scripts/qa/infra/down.sh alpha          # lane alpha only — other lanes keep answering
#   scripts/qa/infra/down.sh alpha --containers   # …and the three QA containers
#   scripts/qa/infra/down.sh --containers   # default lane + containers
#
# ROUND 6: THE LANE ARGUMENT IS THE POINT. Pidfiles used to sit in one flat
# /private/tmp/ripple-qa/, so a second hunter's `down.sh` killed the first
# hunter's app — same filename. Each lane owns
# /private/tmp/ripple-qa/<lane>/, and this touches nothing outside it.
#
# Never touches the owner's ripple-v2-db (it holds his ripplev2 — off limits)
# and never touches anything on :3000.
set -euo pipefail

LANE="default"
CONTAINERS=""
for arg in "$@"; do
  case "$arg" in
    --containers) CONTAINERS=1 ;;
    -*) echo "usage: $0 [<lane>] [--containers]" >&2; exit 2 ;;
    *)  LANE="$arg" ;;
  esac
done

LOGS="/private/tmp/ripple-qa/$LANE"
if [ ! -d "$LOGS" ]; then
  echo "no lane directory $LOGS — nothing to stop for lane \"$LANE\""
else
  for name in qa-app qa-worker qa-stubs; do
    pidfile="$LOGS/$name.pid"
    [ -f "$pidfile" ] || continue
    pid="$(cat "$pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      pkill -P "$pid" 2>/dev/null || true
      kill "$pid" 2>/dev/null || true
      echo "stopped $name (pid $pid) in lane $LANE"
    fi
    rm -f "$pidfile"
  done
fi

if [ -n "$CONTAINERS" ]; then
  docker stop ripple-qa-db ripple-qa-redis ripple-qa-minio >/dev/null
  echo "stopped ripple-qa-db, ripple-qa-redis, ripple-qa-minio"
  echo "(the owner's ripple-v2-db is left alone — nothing of QA's is on it any more)"
fi
