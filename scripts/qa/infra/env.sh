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
QA_NODE_OPTIONS="--require \"$QA_GUARD\""

# NODE_OPTIONS itself, not just QA_NODE_OPTIONS. Exporting only the latter left
# a hole the reviewer walked through: a plain `npx tsx …` in a shell that HAD
# sourced this file ran with no guard at all, and `lib/storage.ts` with no
# S3_ENDPOINT signed against real AWS S3 and the request left the machine. Now
# every node process started from this shell carries the rail by default.
# (Deliberately removing it — `unset NODE_OPTIONS` — is still removing a rail;
# scripts/qa/infra/qa.sh is the entry point that cannot be talked out of it.)
NODE_OPTIONS="$QA_NODE_OPTIONS"

export QA_REPO_ROOT QA_GUARD QA_NODE_OPTIONS NODE_OPTIONS
