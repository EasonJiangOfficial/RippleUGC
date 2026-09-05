#!/usr/bin/env bash
# THE typed entry point. Run everything in the sealed QA environment through
# this and nothing else.
#
#   scripts/qa/infra/qa.sh next dev
#   scripts/qa/infra/qa.sh worker
#   scripts/qa/infra/qa.sh vitest lib/__tests__/foo.test.ts
#   scripts/qa/infra/qa.sh playwright e2e/some.spec.ts
#   scripts/qa/infra/qa.sh tsx scripts/qa/infra/isolation-proof.mts
#
# WHY IT EXISTS: package.json ships `test = vitest run` and `test:e2e =
# playwright test`, both unguarded, and those are what people type. The
# documented NODE_OPTIONS lines were correct and nothing forced them. This
# refuses to run at all when .env.qa is absent, and it injects the guard
# itself, so "I forgot the preload" stops being a way to reach the real world.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"

if [ ! -f "$ROOT/.env.qa" ]; then
  echo "⛔ $ROOT/.env.qa is absent — this is not a sealed QA worktree. Refusing to run anything." >&2
  exit 1
fi

cd "$ROOT"
# shellcheck disable=SC1091
. "$HERE/env.sh"

kind="${1:-}"
[ $# -gt 0 ] && shift || true

case "$kind" in
  next)       exec env NODE_OPTIONS="$QA_NODE_OPTIONS" npx next "$@" ;;
  worker)     exec env NODE_OPTIONS="$QA_NODE_OPTIONS" npx tsx worker/index.ts "$@" ;;
  vitest)     exec env NODE_OPTIONS="$QA_NODE_OPTIONS" npx vitest run "$@" ;;
  playwright)
    # BASE_URL comes from env.sh (derived from QA_PORT). playwright.config.ts
    # throws when QA_GUARD is set and BASE_URL is not, so this is belt-and-
    # braces rather than the only rail.
    exec env NODE_OPTIONS="$QA_NODE_OPTIONS" BASE_URL="$QA_ORIGIN" npx playwright test "$@" ;;
  tsx)        exec env NODE_OPTIONS="$QA_NODE_OPTIONS" npx tsx "$@" ;;
  *)
    echo "usage: $0 <next|worker|vitest|playwright|tsx> [args…]" >&2
    exit 2 ;;
esac
