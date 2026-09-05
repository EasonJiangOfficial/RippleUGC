#!/usr/bin/env bash
# Bring up ONE sealed QA lane: containers, the lane's stub, the lane's app, and
# (opt-in) a worker.
#
#   scripts/qa/infra/up.sh                                     # the default lane
#   QA_LANE=alpha QA_PORT=3101 QA_STUB_PORT=4101 scripts/qa/infra/up.sh
#   QA_LANE=beta  QA_PORT=3102 QA_STUB_PORT=4102 scripts/qa/infra/up.sh
#   QA_LANE=boosted QA_WORKER=1 WORKER_ROLES=publish scripts/qa/infra/up.sh
#
# A lane is QA_LANE + QA_PORT + QA_STUB_PORT, and env.sh derives everything else
# from those three — the origin, every vendor base, the lane database, and the
# directory under /private/tmp/ripple-qa/<lane>/ that holds this lane's pidfiles
# and logs. Two lanes therefore share NOTHING except the Postgres server, the
# Redis container and MinIO. Stop one with `down.sh <lane>`.
#
# ⚠️ THE ONE THING TWO LANES DO SHARE IS THE BullMQ KEYSPACE. `getQueuePrefix()`
# (lib/redis-connection.ts) returns `bull-dev` for every non-production
# environment and takes NO env knob, and `getKeyPrefix()` (lib/redis-namespace.ts)
# returns `dev:` the same way — adding a per-lane knob is an app-code change and
# this environment deliberately has none (docs/QA-ENV.md §12). So two lanes with
# a worker running compete for the same jobs, and lane beta's worker can pick up
# lane alpha's job and look the row up in the WRONG database. That is why the
# worker is OPT-IN per lane: `QA_WORKER=1`. Only one lane should have one.
#
# Every node process started here is preloaded with the guard. ⚠️ The quoting
# in QA_NODE_OPTIONS is load-bearing — this repo's path has spaces in it and
# node SILENTLY IGNORES an unquoted NODE_OPTIONS. See scripts/qa/infra/env.sh.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
cd "$ROOT"

# shellcheck disable=SC1091
. "$HERE/env.sh"

LOGS="$QA_LANE_DIR"
mkdir -p "$LOGS"

# ── containers ──────────────────────────────────────────────────────────────
# ROUND 3: the QA containers have NO EGRESS. `docker exec ripple-qa-minio curl
# example.com` returned 200 from inside a guarded process — an allow-listed
# command reaching the real internet through a container. They now sit on
# `qa-internal`, a bridge with IP masquerade OFF: no NAT, so nothing routes off
# the box, while `-p 127.0.0.1:…` publishing still works.
#
# ⚠️ NOT `docker network create --internal`. That kills port publishing too —
# measured: `redis-cli -p 63801 ping` -> `Connection refused`. Masquerade off is
# the shape that denies egress AND keeps the loopback door.
#
# ROUND 6: `ripple-qa-db` is one of them now. The QA databases used to live on
# the OWNER'S `ripple-v2-db`; they do not any more, and this script no longer
# has any reason to know that container exists.
NET="${QA_DOCKER_NETWORK:-qa-internal}"
if [ -z "$(docker network ls -q -f "name=^${NET}$")" ]; then
  echo "creating docker network $NET (no NAT: containers have no route off this box)"
  docker network create -o com.docker.network.bridge.enable_ip_masquerade=false "$NET" >/dev/null
fi
for c in ripple-qa-db ripple-qa-redis ripple-qa-minio; do
  if [ -z "$(docker ps -q -f "name=^${c}$")" ]; then
    echo "starting container $c"
    docker start "$c" >/dev/null
  fi
  if [ -z "$(docker inspect "$c" --format "{{index .NetworkSettings.Networks \"$NET\"}}" 2>/dev/null)" ]; then
    echo "⛔ $c is NOT on the $NET network — it still has a route to the real internet." >&2
    echo "   Rebuild it with:  docker rm -f $c  then re-run the container line in docs/QA-ENV.md §3." >&2
    exit 1
  fi
done
redis-cli -p 63801 ping >/dev/null
for _ in $(seq 1 60); do docker exec ripple-qa-db pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
node "$HERE/minio-bucket.mjs" >/dev/null

# ── lane database ───────────────────────────────────────────────────────────
# env.sh already pointed DATABASE_URL at ripplev2_qa_<lane>; this creates it.
if [ -n "${QA_LANE:-}" ]; then
  "$HERE/createdb-lane.sh" "$QA_LANE" >/dev/null
fi
# The clone source is never something a process runs on — if it were, creating
# the next lane would be back to terminating live backends.
case "$DATABASE_URL" in
  *"/ripplev2_qa_template"*)
    echo "⛔ DATABASE_URL points at ripplev2_qa_template. That database exists only to be cloned. Refusing." >&2
    exit 1 ;;
esac
echo "lane         : ${QA_LANE:-(default)}"
echo "lane database: $(node -e 'process.stdout.write(new URL(process.env.DATABASE_URL).pathname.slice(1))')"
echo "app origin   : $QA_ORIGIN"
echo "stub base    : $QA_STUB_BASE"
echo "lane dir     : $QA_LANE_DIR"

start() { # start <name> <logfile> -- <cmd...>
  local name="$1" log="$2"; shift 3
  if [ -f "$LOGS/$name.pid" ] && kill -0 "$(cat "$LOGS/$name.pid")" 2>/dev/null; then
    echo "$name already running (pid $(cat "$LOGS/$name.pid"))"; return
  fi
  "$@" >"$log" 2>&1 &
  echo $! > "$LOGS/$name.pid"
  echo "$name  pid $(cat "$LOGS/$name.pid")  log $log"
}

# ── the lane's stub, on the lane's own port ─────────────────────────────────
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
  echo "qa-stubs  (not built yet — every third-party call will fail to connect on $QA_STUB_BASE, which is loud, not silent)"
fi

# ── app ─────────────────────────────────────────────────────────────────────
NODE_OPTIONS="$QA_NODE_OPTIONS" start qa-app "$LOGS/app.log" -- npx next dev -p "$QA_PORT"

# ── worker — OPT-IN, because the BullMQ keyspace is shared (header) ─────────
if [ -n "${QA_WORKER:-}" ] && [ -z "${QA_NO_WORKER:-}" ]; then
  for other in /private/tmp/ripple-qa/*/qa-worker.pid; do
    [ -e "$other" ] || continue
    [ "$other" = "$LOGS/qa-worker.pid" ] && continue
    if kill -0 "$(cat "$other")" 2>/dev/null; then
      echo "⚠️  another lane's worker is already running ($other). BullMQ's prefix is 'bull-dev' for" >&2
      echo "    EVERY non-production environment and takes no env knob, so these two workers share one" >&2
      echo "    queue: either can pick up either lane's job and look the row up in the wrong database." >&2
      echo "    Run a worker in ONE lane at a time. See the header of this script." >&2
    fi
  done
  NODE_OPTIONS="$QA_NODE_OPTIONS" start qa-worker "$LOGS/worker.log" -- npx tsx worker/index.ts
  echo "worker roles : ${WORKER_ROLES}"
else
  echo "qa-worker    (not started — set QA_WORKER=1 for the ONE lane that needs it)"
fi

# ── clear the stub's knobs, so a lane cannot inherit the last one's lies ────
# An audit found sheets.shortRows, oauth.tokenError=invalid_grant,
# rapidapi.status=402 and supabase 4xx still armed from an earlier lane, and a
# healthy sheets append answering HTTP 500 because of it. A lane must start
# from the OFF values, and must be able to SHOW that it did. Each lane has its
# own stub PROCESS now, so this resets only its own knobs.
if [ -n "$STUB_ENTRY" ]; then
  for _ in $(seq 1 60); do
    curl -fsS -o /dev/null "$QA_STUB_BASE/qa/health" 2>/dev/null && break
    sleep 0.2
  done
  if curl -fsS -X POST "$QA_STUB_BASE/qa/reset" >/dev/null 2>&1; then
    echo "stub reset — knobs at lane start:"
    curl -fsS "$QA_STUB_BASE/qa/knobs" || true
    echo
  else
    echo "⚠️  could not reset the stub on $QA_STUB_BASE — a lane may be inheriting armed knobs. STOP and check." >&2
  fi
fi

# ── wait for the app, and prove the guard is in it ──────────────────────────
for _ in $(seq 1 120); do
  if curl -sS -o /dev/null "$QA_ORIGIN/api/health" 2>/dev/null \
     || curl -sS -o /dev/null "$QA_ORIGIN/" 2>/dev/null; then
    echo "app answering on $QA_ORIGIN"
    break
  fi
  sleep 1
done
if ! grep -q "qa-preflight" "$LOGS/app.log"; then
  echo "⚠️  the guard banner is NOT in $LOGS/app.log — the preload may not have applied. STOP and check before hunting." >&2
fi
