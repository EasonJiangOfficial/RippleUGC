#!/bin/sh
# Load the sealed QA environment into the CURRENT shell.
#
#   . scripts/qa/infra/env.sh            # from the v2-qa worktree root
#
# WHY A SHELL EXPORTER AND NOT dotenv-cli: `next dev`, `tsx`, `vitest` and
# `playwright` are four different launchers with four different --env-file
# stories, and dotenv-cli is not a dependency of this repo. Exported process
# env is the one input all four already agree on, and Next.js gives real
# process env precedence over any .env file it finds. The QA worktree has NO
# .env.local (deliberately — a missing one resolves DATABASE_URL to the MAIN
# checkout's production Supabase pooler), so nothing competes with these.
#
# This script is a CONVENIENCE, never the safety rail. The rail is
# scripts/qa/guard/qa-preflight.cjs, preloaded via NODE_OPTIONS=--require,
# which re-asserts every critical line inside the process that will act on it.
QA_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE:-$0}")/../../.." && pwd)"

if [ ! -f "$QA_REPO_ROOT/.env.qa" ]; then
  echo "⛔ $QA_REPO_ROOT/.env.qa is absent — this is not a sealed QA worktree. Refusing to load a half environment." >&2
  return 1 2>/dev/null || exit 1
fi

# WORKER_ROLES is a LANE choice, so a caller's value outranks the `.env.qa`
# default. Before this, `.env.qa` re-set it under `set -a` and a lane that
# exported `WORKER_ROLES=housekeeping` got `publish` with no error (e2e run,
# 2026-10-29). Only a non-empty value is kept; unset/empty falls through to the
# file, and the guard still refuses one that resolves to ALL roles.
_qa_caller_worker_roles="${WORKER_ROLES:-}"
set -a
# shellcheck disable=SC1091
. "$QA_REPO_ROOT/.env.qa"
set +a
if [ -n "$_qa_caller_worker_roles" ]; then WORKER_ROLES="$_qa_caller_worker_roles"; export WORKER_ROLES; fi
unset _qa_caller_worker_roles

# ── A LANE IS THREE NUMBERS AND A NAME ──────────────────────────────────────
#
# ROUND 6. Before this, "a second stack" meant QA_PORT and nothing else: the
# stub was ONE process on 4100 with GLOBAL knobs, so lane beta arming
# `rapidapi.status=402` changed what lane alpha's app saw, and both lanes wrote
# their pidfiles and logs over each other in /private/tmp/ripple-qa/. Two
# hunters could not run at the same time without manufacturing each other's
# findings.
#
# A lane is now self-contained, and everything below is DERIVED — nothing a
# hunter has to keep consistent by hand:
#
#   QA_LANE       the name. Picks the database (ripplev2_qa_<lane>) and the
#                 directory that holds this lane's pidfiles and logs. Empty
#                 means the shared hunt database `ripplev2_qa` and the
#                 directory `default`.
#   QA_PORT       the app.  3100 by default.
#   QA_STUB_PORT  the stub. 4100 by default.
#
# :3000 is refused for either port — the owner records there — and the guard
# refuses the origin a second time in-process.
QA_LANE="${QA_LANE:-}"
QA_PORT="${QA_PORT:-3100}"
QA_STUB_PORT="${QA_STUB_PORT:-4100}"
for _qa_p in "$QA_PORT" "$QA_STUB_PORT"; do
  if [ "$_qa_p" = "3000" ]; then
    echo "⛔ port 3000 is the owner's recording server. Refusing." >&2
    return 1 2>/dev/null || exit 1
  fi
done
if [ "$QA_PORT" = "$QA_STUB_PORT" ]; then
  echo "⛔ QA_PORT and QA_STUB_PORT are both $QA_PORT — a lane's app and its stub cannot share a port." >&2
  return 1 2>/dev/null || exit 1
fi
if [ -n "$QA_LANE" ] && ! printf '%s' "$QA_LANE" | grep -qE '^[a-z][a-z0-9_]{0,30}$'; then
  echo "⛔ QA_LANE=\"$QA_LANE\" — lowercase letters, digits and underscore only." >&2
  return 1 2>/dev/null || exit 1
fi

# The app origin, and every variable that aims something at it.
QA_ORIGIN="http://localhost:$QA_PORT"
PORT="$QA_PORT"
NEXTAUTH_URL="$QA_ORIGIN"
NEXT_PUBLIC_APP_URL="$QA_ORIGIN"
BASE_URL="$QA_ORIGIN"
# The MCP connector's OAuth issuer (Claude / ChatGPT). Unset = connector off.
MCP_ISSUER="$QA_ORIGIN"

# The lane's OWN stub, and every vendor base that must land on it. The guard
# rewrites the known third-party HOSTS to $QA_STUB_BASE by itself; these three
# are the bases the APP reads directly, so a lane whose stub moved and whose
# vendor bases did not would send half its traffic to the other lane's stub —
# and the knobs armed there. They are derived here for the same reason
# NEXTAUTH_URL is: so they cannot disagree with the port.
#   POST_FOR_ME_API_BASE  lib/providers/post-for-me.ts
#   DISCORD_API_BASE      lib/discord/api-base.ts (the one place, since the
#                         review named the two hardcoded copies)
#   SUPABASE_URL          the stub's supabase route
QA_STUB_BASE="http://localhost:$QA_STUB_PORT"
POST_FOR_ME_API_BASE="$QA_STUB_BASE/pfm"
DISCORD_API_BASE="$QA_STUB_BASE/discord/api/v10"
SUPABASE_URL="$QA_STUB_BASE/supabase"

# The lane's database. Done HERE and not only in up.sh, so `qa.sh vitest`,
# `qa.sh tsx` and a hand-run script in a lane's shell all reach the SAME
# database the lane's app is on. lane-db.mts always re-points itself at
# `ripplev2_qa` for maintenance, so creating and dropping still work.
# ⚠️ IDEMPOTENT ON PURPOSE. up.sh sources this file and then calls
# createdb-lane.sh, which sources it AGAIN in the same lane's environment. A
# suffix-strip (`${DATABASE_URL%/ripplev2_qa}`) does not match a URL that is
# already `…/ripplev2_qa_alpha`, so the second pass appended a second copy and
# produced `…/ripplev2_qa_alpha/ripplev2_qa_alpha`. Replacing the whole last
# path segment cannot do that.
if [ -n "$QA_LANE" ]; then
  DATABASE_URL="${DATABASE_URL%/*}/ripplev2_qa_${QA_LANE}"
  DIRECT_URL="$DATABASE_URL"
fi

# ── the lane's OWN Redis, because the BullMQ prefix is NOT a knob ───────────
#
# ROUND 7. `getQueuePrefix()` (lib/redis-connection.ts) returns `bull-dev` for
# EVERY non-production environment and reads no env var, so two lanes' workers
# on one Redis compete for the same jobs — either can claim the other's job and
# then look the row up in the WRONG lane database. That is why the worker used
# to be opt-in for one lane only.
#
# ⛔ THE OBVIOUS FIX DOES NOT WORK, AND IT FAILS SILENTLY. A Redis logical
# database (`redis://…:63801/5`) looks like it should separate them, and the
# guard would accept it. It does not. `getRedisConnection()` does not hand the
# URL to ioredis — it PARSES the URL and rebuilds an options object field by
# field (host, port, password, username, tls), and `db` is not one of the
# fields it copies. Measured, twice, through the app's own producer:
#
#   REDIS_URL            = redis://127.0.0.1:63801/5
#   new URL().pathname   = /5            <- the index is right there
#   getRedisConnection() = {"host":"127.0.0.1","port":63801}
#   has 'db' key?        = false
#   ENQUEUED jobId       = dbprobe-1788606581024   (asked for db 5)
#   redis-cli -n 5 keys 'bull-dev:*'  ->  (empty)
#   redis-cli -n 0 keys 'bull-dev:*'  ->  bull-dev:publish-post:dbprobe-…
#
# Both jobs asked for db 5 and both landed in db 0. Worse than useless: the
# rate limiters and OAuth state (which use `new IORedis(url, …)` and DO honour
# the path) would have split while every worker stayed on db 0, so the lanes
# would LOOK isolated and would not be.
#
# `port` is a field `getRedisConnection()` does copy. So the separation is a
# SERVER per lane, not a database per lane, and it needs no lib/ change:
QA_REDIS_PORT=$((63801 + QA_PORT - 3100))
REDIS_URL="redis://127.0.0.1:$QA_REDIS_PORT"
# The base lane (QA_PORT 3100) lands on 63801 by construction and keeps the
# original `ripple-qa-redis`. Every other lane gets its own container, named
# for the lane so `down.sh <lane> --containers` can find it without guessing.
if [ "$QA_REDIS_PORT" = "63801" ]; then
  QA_REDIS_CONTAINER="ripple-qa-redis"
else
  QA_REDIS_CONTAINER="ripple-qa-redis-${QA_LANE:-$QA_REDIS_PORT}"
fi
# ⚠️ DERIVED HERE, NEVER PREFIXED. `.env.qa` sets REDIS_URL and this file loads
# it under `set -a`, so a caller's `REDIS_URL=… some-command` prefix is
# OVERWRITTEN by the block above with no error — measured: a probe passed
# `redis://127.0.0.1:63801/5` on the command line and the process read
# `redis://localhost:63801`. Same shape as the NODE_OPTIONS trap, different
# variable. The three lane values are the only input; this is the output.

# Pidfiles and logs, per lane. One flat directory meant `down.sh` in lane beta
# killed lane alpha's app: the pidfile name was the same file.
QA_LANE_DIR="/private/tmp/ripple-qa/${QA_LANE:-default}"

# The lane's Next build directory. MEASURED, not precautionary: with both lanes
# on `.next`, lane beta's server printed `⨯ Another next dev server is already
# running. - PID: <alpha's>` and exited, and `GET :3102/` answered 000. Next 16
# takes a dev lock under the build directory and it is per DIRECTORY, not per
# port. `next.config.ts` reads this and falls back to `.next`, so nothing
# outside a named lane changes. Gitignored as `.next-qa-*`.
if [ -n "$QA_LANE" ]; then
  QA_DIST_DIR=".next-qa-$QA_LANE"
  export QA_DIST_DIR
fi

export QA_LANE QA_PORT QA_STUB_PORT QA_ORIGIN QA_STUB_BASE QA_LANE_DIR
# QA_REDIS_PORT is exported for the GUARD, not only for the launchers: the
# guard's REDIS_URL assertion checks the port against this value and fails
# closed when it is unset, so an unexported one is a refusal, not a bypass.
export QA_REDIS_PORT QA_REDIS_CONTAINER REDIS_URL
export PORT NEXTAUTH_URL NEXT_PUBLIC_APP_URL BASE_URL MCP_ISSUER
export POST_FOR_ME_API_BASE DISCORD_API_BASE SUPABASE_URL DATABASE_URL DIRECT_URL

# The preload line every QA launcher uses. ⚠️ THE QUOTES ARE LOAD-BEARING:
# this repo's path contains spaces ("Local Dev Projects"), and node splits
# NODE_OPTIONS on whitespace. Unquoted, node SILENTLY IGNORES the whole
# variable — no error, no preload, and the process runs with real egress.
# Proven: `node -e "console.log(process.execArgv)"` shows an empty execArgv
# with the unquoted form and the guard's banner with this one.
QA_GUARD="$QA_REPO_ROOT/scripts/qa/guard/qa-preflight.cjs"
#
# ⛔⛔ NEVER SET NODE_OPTIONS YOURSELF IN THIS WORKTREE. ⛔⛔
#
# ROUND 4. This is a PLAIN ASSIGNMENT, and a caller's `NODE_OPTIONS=… cmd`
# prefix REPLACES it — node reads NODE_OPTIONS and nothing else, so the guard
# is silently gone with no error and no banner. Measured:
#   . env.sh && NODE_OPTIONS="--max-old-space-size=9216" npx tsx -e '<net.connect
#   10.0.0.123:5599>'  ->  guarded = false, and the LAN sink logged
#   `TCP recv 18 bytes: "tsx-heapflag-probe"`.
# Nobody reads "I raised the heap" as "I took a safety rail off", and this
# campaign's own ground rules asked for a heap flag — so THE HEAP FLAG IS IN
# HERE, and there is no longer a reason to type one. `tsc` runs through
# `scripts/qa/infra/qa.sh tsc`; a script runs through `npm run qa:tsx` /
# `npm run qa:node` (or `qa.sh tsx` / `qa.sh node`).
#
# 9216 MB: the repo's own `npm run build` pins 6144 and CLAUDE.md's local gate
# uses 5120 for `tsc --noEmit`; this is above both, so no lane needs more.
#
# ⛳ `--no-experimental-webstorage` IS THE THIRD FLAG, AND IT IS A RAIL FOR THE
# TESTS RATHER THAN AGAINST THE NETWORK (added 2026-09-05).
#
# This box runs node 26.5.0, which ships a GLOBAL `localStorage`. It shadows
# the one jsdom installs, so inside a jsdom suite `window.localStorage` reads
# back `undefined` and every `.clear()` in a `beforeEach` throws — measured
# here as `Tests 117 failed` across FOUR component suites that have nothing to
# do with each other (`components/pricing/__tests__/EarningsFlow.test.tsx`,
# `lib/i18n/__tests__/editor-locale-provider.component.test.tsx`, and the flow
# storage and rtl suites), all with the identical
# `TypeError: Cannot read properties of undefined (reading 'clear')`.
#
# ⚠️ IT LOOKS LIKE A CODE REGRESSION AND IT IS NOT ONE — the failures land on
# whatever suite you happen to be running, so the first read is always "my
# change broke the store". CLAUDE.md's own local gate has carried this flag
# since the node 26 upgrade (`NODE_OPTIONS="--no-experimental-webstorage …"`);
# the sealed door did not, so `qa.sh vitest` could not reproduce a green run
# that the documented command produced. This closes that gap.
#
# ⛔ IT REMOVES NO RAIL. It turns OFF an experimental node built-in; the guard
# `--require` and the heap ceiling are untouched, and it must stay in THIS
# variable rather than being typed as a prefix, for the reason stated above.
QA_NODE_OPTIONS="--require \"$QA_GUARD\" --max-old-space-size=9216 --no-experimental-webstorage"

# NODE_OPTIONS itself, not just QA_NODE_OPTIONS. Exporting only the latter left
# a hole the reviewer walked through: a plain `npx tsx …` in a shell that HAD
# sourced this file ran with no guard at all, and `lib/storage.ts` with no
# S3_ENDPOINT signed against real AWS S3 and the request left the machine. Now
# every node process started from this shell carries the rail by default.
# (Deliberately removing it — `unset NODE_OPTIONS` — is still removing a rail;
# scripts/qa/infra/qa.sh is the entry point that cannot be talked out of it.)
NODE_OPTIONS="$QA_NODE_OPTIONS"

# ── git's own transports, pointed at `false` ────────────────────────────────
# ROUND 3. `git archive --remote=10.0.0.123:repo.git HEAD` spawned `ssh` as a
# GRANDCHILD and made a real TCP connection attempt to a non-loopback address —
# a process the child allow-list never saw and the socket floor is not in.
# `archive` is on the guard's refused-subcommand list now, and these two make
# the whole class dead without needing a pattern to be right: any git transport
# that shells out dies before it opens a socket. The guard injects the same two
# into every child it spawns; this covers the git YOU type in a sealed shell.
GIT_SSH_COMMAND="/usr/bin/false"
GIT_PROXY_COMMAND="/usr/bin/false"
GIT_TERMINAL_PROMPT="0"

# ── the QA containers' network ──────────────────────────────────────────────
# `ripple-qa-redis` and `ripple-qa-minio` sit on `qa-internal`, a user-defined
# bridge created with `-o com.docker.network.bridge.enable_ip_masquerade=false`.
# No NAT means no route off the box, so `docker exec ripple-qa-minio curl
# example.com` times out — while `-p 127.0.0.1:…` publishing still works, which
# a `--internal` network breaks (measured: `redis-cli -p 63801 ping` ->
# `Connection refused` on `--internal`, `PONG` on this one). up.sh creates it.
# ROUND 6: `ripple-qa-db` joined them. Every QA database moved OFF the owner's
# `ripple-v2-db` container onto a Postgres server of QA's own — same image,
# same major version — published on 127.0.0.1:5434 only. The owner's server on
# 5433 is now simply a denied destination (the guard refuses that port for any
# Postgres URL), which is what finally makes `docker exec ripple-v2-db` not
# worth reaching for: there is nothing of QA's on the other side of it.
QA_DOCKER_NETWORK="qa-internal"

export QA_REPO_ROOT QA_GUARD QA_NODE_OPTIONS NODE_OPTIONS
export GIT_SSH_COMMAND GIT_PROXY_COMMAND GIT_TERMINAL_PROMPT QA_DOCKER_NETWORK
