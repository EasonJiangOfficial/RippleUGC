#!/usr/bin/env bash
# Create ripplev2_qa_<lane>, owned by ripple_qa, cloned from ripplev2_qa_template.
#
#   scripts/qa/infra/createdb-lane.sh boosted
#
# Cloning the migrated template instead of re-running 144 migrations is the
# whole reason each hunter can have its own database: a clone is ~1s, a
# migrate is minutes, and a lane that shares a database with another lane
# produces findings neither lane can reproduce.
#
# ⛔ ROUND 3: THIS SCRIPT NO LONGER RUNS `docker exec … psql -U postgres`.
# It used to, and the round-3 review measured what that is worth: the identical
# command, from inside a fully guarded node process, gave a Postgres SUPERUSER
# session on the container that holds the owner's `ripplev2` — bypassing the
# `ripple_qa` role, the REVOKE, the `_qa` name assertion and the Prisma
# constructor rail at once. The guard now refuses a docker container subcommand
# that names anything but a `ripple-qa-*` container; this script must not be the
# place a hunter copies the superuser form from. Everything goes over TCP as
# `ripple_qa` through scripts/qa/infra/lane-db.mts.
#
# ⚠️ `ripple_qa` needs CREATEDB, which only a superuser can grant. It is one
# line, it runs once, it touches no database, and lane-db.mts prints it when it
# is missing. See docs/QA-ENV.md §13, "the one owner-run step".
set -euo pipefail

LANE="${1:-}"
if [ -z "$LANE" ] || ! printf '%s' "$LANE" | grep -qE '^[a-z][a-z0-9_]{0,30}$'; then
  echo "usage: $0 <lane>   (lowercase letters, digits, underscore)" >&2
  exit 2
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
cd "$ROOT"
# ⛔ ROUND 5: SOURCED UNCONDITIONALLY, AND THE `if [ -z "${QA_GUARD:-}" ]`
# THAT USED TO WRAP IT IS GONE. That predicate tested the PRESENCE of QA_GUARD
# — the exact mistake round 4 removed from `next.config.ts` — and env.sh
# EXPORTS QA_GUARD, so in a shell that sourced it the re-source was skipped and
# this script handed its `npx tsx lane-db.mts` child whatever NODE_OPTIONS the
# caller had. Measured before: `NODE_OPTIONS="--max-old-space-size=9216"
# scripts/qa/infra/createdb-lane.sh <lane>` -> `guard installed = false` in the
# child. env.sh sets `NODE_OPTIONS="$QA_NODE_OPTIONS"` on every source, so
# sourcing every time IS the fact-check; it re-derives DATABASE_URL to the same
# server, and lane-db.mts rewrites the path to `ripplev2_qa` regardless.
# shellcheck disable=SC1091
. "$HERE/env.sh"

npx tsx "$HERE/lane-db.mts" create "$LANE"

DB="ripplev2_qa_${LANE}"
echo
echo "Point a lane at it with:"
echo "  . scripts/qa/infra/env.sh"
echo "  export DATABASE_URL=\"\${DATABASE_URL%/ripplev2_qa}/${DB}\" DIRECT_URL=\"\$DATABASE_URL\""
