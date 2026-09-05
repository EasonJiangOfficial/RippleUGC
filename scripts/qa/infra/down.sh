#!/usr/bin/env bash
# Stop this QA lane's processes.
#
#   scripts/qa/infra/down.sh              # app, worker, stubs
#   scripts/qa/infra/down.sh --containers # …and the two QA containers
#
# Never touches ripple-v2-db (it holds ripplev2, which the owner is recording
# against) and never touches anything on :3000.
set -euo pipefail
LOGS="/private/tmp/ripple-qa"

for name in qa-app qa-worker qa-stubs; do
  pidfile="$LOGS/$name.pid"
  [ -f "$pidfile" ] || continue
  pid="$(cat "$pidfile")"
  if kill -0 "$pid" 2>/dev/null; then
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
    echo "stopped $name (pid $pid)"
  fi
  rm -f "$pidfile"
done

if [ "${1:-}" = "--containers" ]; then
  docker stop ripple-qa-redis ripple-qa-minio >/dev/null
  echo "stopped ripple-qa-redis, ripple-qa-minio (ripple-v2-db left running — it holds the owner's ripplev2)"
fi
