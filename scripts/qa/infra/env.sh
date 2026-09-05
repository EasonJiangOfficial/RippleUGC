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

set -a
# shellcheck disable=SC1091
. "$QA_REPO_ROOT/.env.qa"
set +a

# ── The stack's port, and everything derived from it ────────────────────────
# QA_PORT exists so a SECOND sealed stack (the onboarding rebuild) can run
# beside this one on its own port and its own lane database. 3100 is the
# default, so an existing lane sees no change. :3000 is refused outright — the
# owner records there — and the guard refuses it a second time in-process.
QA_PORT="${QA_PORT:-3100}"
if [ "$QA_PORT" = "3000" ]; then
  echo "⛔ QA_PORT=3000 is the owner's recording server. Refusing." >&2
  return 1 2>/dev/null || exit 1
fi
QA_ORIGIN="http://localhost:$QA_PORT"
PORT="$QA_PORT"
NEXTAUTH_URL="$QA_ORIGIN"
NEXT_PUBLIC_APP_URL="$QA_ORIGIN"
BASE_URL="$QA_ORIGIN"
export QA_PORT QA_ORIGIN PORT NEXTAUTH_URL NEXT_PUBLIC_APP_URL BASE_URL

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
QA_NODE_OPTIONS="--require \"$QA_GUARD\" --max-old-space-size=9216"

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
QA_DOCKER_NETWORK="qa-internal"

export QA_REPO_ROOT QA_GUARD QA_NODE_OPTIONS NODE_OPTIONS
export GIT_SSH_COMMAND GIT_PROXY_COMMAND GIT_TERMINAL_PROMPT QA_DOCKER_NETWORK
