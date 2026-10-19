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
# It used to, aimed at the OWNER'S Postgres container, and the round-3 review
# measured what that is worth: the identical command, from inside a fully
# guarded node process, gave a Postgres SUPERUSER session on the container that
# holds the database he is recording against. Everything goes over TCP as
# `ripple_qa` through scripts/qa/infra/lane-db.mts.
#
# ✅ ROUND 6: THERE IS NO OWNER-RUN STEP ANY MORE. QA has its own Postgres
# server (`ripple-qa-db`, 127.0.0.1:5434), `ripple_qa` was created there WITH
# CREATEDB, and `vector` + `pg_trgm` live in that server's `template1` so every
# clone inherits them with no CREATE EXTENSION. Nothing here needs elevation,
# and nothing here needs the owner's container.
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

# The template is minted once and lags main's migrations, so a fresh clone can
# miss tables and columns (a whole hunt suite red on "column does not exist").
# Apply what is pending to THIS lane only, inside the same sealed env (qa.sh
# re-sources env.sh with QA_LANE, which points DATABASE_URL at the lane).
QA_LANE="$LANE" "$HERE/qa.sh" node node_modules/prisma/build/index.js migrate deploy

DB="ripplev2_qa_${LANE}"
echo
echo "Point a lane at it with:"
echo "  . scripts/qa/infra/env.sh"
echo "  export DATABASE_URL=\"\${DATABASE_URL%/ripplev2_qa}/${DB}\" DIRECT_URL=\"\$DATABASE_URL\""
