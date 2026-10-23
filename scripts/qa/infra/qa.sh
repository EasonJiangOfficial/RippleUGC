#!/usr/bin/env bash
# THE typed entry point. Run everything in the sealed QA environment through
# this and nothing else.
#
#   scripts/qa/infra/qa.sh next dev
#   scripts/qa/infra/qa.sh worker
#   scripts/qa/infra/qa.sh vitest lib/__tests__/foo.test.ts
#   scripts/qa/infra/qa.sh playwright e2e/some.spec.ts
#   scripts/qa/infra/qa.sh tsx scripts/qa/infra/isolation-proof.mts
#   scripts/qa/infra/qa.sh tsc --noEmit
#   scripts/qa/infra/qa.sh node -e '…'
#
# ⛔ AND NEVER `NODE_OPTIONS=… <anything>` IN THIS WORKTREE: node reads that one
# variable, so a prefix REPLACES the --require that IS the guard. The heap flag
# lives in QA_NODE_OPTIONS (env.sh) precisely so the one command that used to
# need a prefix — tsc — has a verb here instead.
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
    #
    # ROUND 5. This verb used to be hardcoded to `npx playwright test`, so
    # `qa.sh playwright screenshot <url> <file>` died in loadConfig — and the
    # owner's own global CLAUDE.md tells a hunter to type
    # `npx playwright screenshot …` after any UI change. With no guarded door
    # for it, the bare form WAS the documented flow, and the bare form walked a
    # real browser out to the internet (round 5, docs/QA-ENV.md §15). The CLI
    # subcommands are passed through as themselves; anything else is still a
    # spec-file argument to `playwright test`.
    #
    # ⛔ ROUND 6. `install` and `install-deps` are REFUSED here. Both DOWNLOAD —
    # `install` fetches browser builds from Playwright's CDN, `install-deps`
    # runs the system package manager — so the one door that exists to keep a
    # hunter off the bare CLI was also the one door that fetched from the
    # internet. The browsers this environment uses are already on disk under
    # ~/Library/Caches/ms-playwright (the child allow-list names that root);
    # a lane that genuinely needs a new browser build asks the orchestrator,
    # outside the sealed tree, exactly as it does for `git fetch`.
    case "${1:-}" in
      install|install-deps)
        echo "⛔ qa.sh refuses \`playwright $1\` — it downloads (browser builds / system packages) and this environment is sealed." >&2
        echo "   The browsers are already installed under ~/Library/Caches/ms-playwright." >&2
        echo "   If one is genuinely missing, ask the orchestrator to install it OUTSIDE this worktree." >&2
        exit 1 ;;
      screenshot|pdf|open|codegen|cr|ff|wk|show-trace|show-report|merge-reports|clear-cache|test)
        exec env NODE_OPTIONS="$QA_NODE_OPTIONS" BASE_URL="$QA_ORIGIN" npx playwright "$@" ;;
      *)
        exec env NODE_OPTIONS="$QA_NODE_OPTIONS" BASE_URL="$QA_ORIGIN" npx playwright test "$@" ;;
    esac ;;
  tsx)        exec env NODE_OPTIONS="$QA_NODE_OPTIONS" npx tsx "$@" ;;
  # ROUND 4. `tsc` and `node` exist so nobody has a REASON to type a
  # NODE_OPTIONS prefix — a prefix REPLACES the variable the guard lives in, so
  # `NODE_OPTIONS=--max-old-space-size=9216 npx tsc` runs the type-check with no
  # rails at all. The heap is in QA_NODE_OPTIONS now (env.sh), so these two
  # inherit it: `qa.sh tsc --noEmit` is the sealed local gate.
  # ROUND 5. Restore `next-env.d.ts` FIRST. `next.config.ts` gives every lane its
  # own `distDir` (QA_DIST_DIR), and `next dev` REWRITES the tracked
  # `next-env.d.ts` to `import "./<that dir>/dev/types/routes.d.ts"`. A lane that
  # is killed mid-run never puts it back, so the whole worktree's type-check then
  # reads a dead lane's half-written generated file and reports dozens of
  # TS1005/TS1002 syntax errors that name a path nobody edited. It is an `import`,
  # not a glob, so NO `exclude` in tsconfig.json can filter it — measured: the
  # lane's 572 files stay in the program under every pattern tried.
  # `git checkout -- next-env.d.ts` is already allow-listed as a child command by
  # the preflight guard, which is what makes this the sanctioned repair.
  tsc)        git checkout -- next-env.d.ts 2>/dev/null || true
              exec env NODE_OPTIONS="$QA_NODE_OPTIONS" npx tsc "$@" ;;
  node)       exec env NODE_OPTIONS="$QA_NODE_OPTIONS" node "$@" ;;
  *)
    echo "usage: $0 <next|worker|vitest|playwright|tsx|tsc|node> [args…]" >&2
    exit 2 ;;
esac
