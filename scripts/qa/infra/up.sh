#!/usr/bin/env bash
# Bring up one sealed QA lane: containers, stubs, dev server on 3100, worker.
#
#   scripts/qa/infra/up.sh                      # hunt DB, WORKER_ROLES from .env.qa
#   QA_LANE=boosted scripts/qa/infra/up.sh      # ripplev2_qa_boosted
#   WORKER_ROLES=publish,housekeeping scripts/qa/infra/up.sh
#   QA_NO_WORKER=1 scripts/qa/infra/up.sh       # app only
#
# Logs and pids: /private/tmp/ripple-qa/. Stop with scripts/qa/infra/down.sh.
#
# Every node process started here is preloaded with the guard. ⚠️ The quoting
# in QA_NODE_OPTIONS is load-bearing — this repo's path has spaces in it and
# node SILENTLY IGNORES an unquoted NODE_OPTIONS. See scripts/qa/infra/env.sh.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
LOGS="/private/tmp/ripple-qa"
mkdir -p "$LOGS"
cd "$ROOT"

# shellcheck disable=SC1091
. "$HERE/env.sh"

# ── containers ──────────────────────────────────────────────────────────────
for c in ripple-qa-redis ripple-qa-minio; do
  if [ -z "$(docker ps -q -f "name=^${c}$")" ]; then
    echo "starting container $c"
    docker start "$c" >/dev/null
  fi
done
if [ -z "$(docker ps -q -f 'name=^ripple-v2-db$')" ]; then
  echo "⛔ ripple-v2-db is not running — that container holds ripplev2_qa. Start it before this script." >&2
  exit 1
fi
redis-cli -p 63801 ping >/dev/null
node "$HERE/minio-bucket.mjs" >/dev/null

# ── lane database ───────────────────────────────────────────────────────────
if [ -n "${QA_LANE:-}" ]; then
  "$HERE/createdb-lane.sh" "$QA_LANE" >/dev/null
  DATABASE_URL="${DATABASE_URL%/ripplev2_qa}/ripplev2_qa_${QA_LANE}"
  DIRECT_URL="$DATABASE_URL"
  export DATABASE_URL DIRECT_URL
fi
echo "lane database: $(node -e 'process.stdout.write(new URL(process.env.DATABASE_URL).pathname.slice(1))')"
echo "worker roles : ${WORKER_ROLES}"

start() { # start <name> <logfile> -- <cmd...>
  local name="$1" log="$2"; shift 3
  if [ -f "$LOGS/$name.pid" ] && kill -0 "$(cat "$LOGS/$name.pid")" 2>/dev/null; then
    echo "$name already running (pid $(cat "$LOGS/$name.pid"))"; return
  fi
  "$@" >"$log" 2>&1 &
  echo $! > "$LOGS/$name.pid"
  echo "$name  pid $(cat "$LOGS/$name.pid")  log $log"
}

# ── stubs (built by the stubs lane; absent is fine, the guard still denies) ──
STUB_ENTRY=""
for candidate in "$ROOT/scripts/qa/stubs/server.mjs" "$ROOT/scripts/qa/stubs/server.mts" "$ROOT/scripts/qa/stubs/server.ts"; do
  [ -f "$candidate" ] && STUB_ENTRY="$candidate" && break
done
if [ -n "$STUB_ENTRY" ]; then
  # .mjs runs on bare node; .mts/.ts needs tsx. The stubs lane owns the entry
  # point, so both shapes are accepted rather than dictating one.
  case "$STUB_ENTRY" in
    *.mjs) start qa-stubs "$LOGS/stubs.log" -- node "$STUB_ENTRY" ;;
    *)     start qa-stubs "$LOGS/stubs.log" -- npx tsx "$STUB_ENTRY" ;;
  esac
else
  echo "qa-stubs  (not built yet — every third-party call will fail to connect on :4100, which is loud, not silent)"
fi

# ── app on 3100 ─────────────────────────────────────────────────────────────
NODE_OPTIONS="$QA_NODE_OPTIONS" start qa-app "$LOGS/app.log" -- npx next dev -p 3100

# ── worker ──────────────────────────────────────────────────────────────────
if [ -z "${QA_NO_WORKER:-}" ]; then
  NODE_OPTIONS="$QA_NODE_OPTIONS" start qa-worker "$LOGS/worker.log" -- npx tsx worker/index.ts
fi

# ── wait for the app, and prove the guard is in it ──────────────────────────
for _ in $(seq 1 60); do
  if curl -sS -o /dev/null "http://localhost:3100/api/health" 2>/dev/null \
     || curl -sS -o /dev/null "http://localhost:3100/" 2>/dev/null; then
    echo "app answering on http://localhost:3100"
    break
  fi
  sleep 1
done
if ! grep -q "qa-preflight" "$LOGS/app.log"; then
  echo "⚠️  the guard banner is NOT in $LOGS/app.log — the preload may not have applied. STOP and check before hunting." >&2
fi
