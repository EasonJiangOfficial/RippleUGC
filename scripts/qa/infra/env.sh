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
set -a
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE:-$0}")/../../.." && pwd)/.env.qa"
set +a

# The preload line every QA launcher uses. ⚠️ THE QUOTES ARE LOAD-BEARING:
# this repo's path contains spaces ("Local Dev Projects"), and node splits
# NODE_OPTIONS on whitespace. Unquoted, node SILENTLY IGNORES the whole
# variable — no error, no preload, and the process runs with real egress.
# Proven: `node -e "console.log(process.execArgv)"` shows an empty execArgv
# with the unquoted form and the guard's banner with this one.
QA_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE:-$0}")/../../.." && pwd)"
QA_GUARD="$QA_REPO_ROOT/scripts/qa/guard/qa-preflight.cjs"
QA_NODE_OPTIONS="--require \"$QA_GUARD\""
export QA_REPO_ROOT QA_GUARD QA_NODE_OPTIONS
