#!/usr/bin/env bash
# Drop and re-clone ripplev2_qa_<lane> from ripplev2_qa_template.
#
#   scripts/qa/infra/reset-lane-db.sh boosted
#
# A hunt round leaves a lane's data in a state the next round's repro cannot
# assume. Reset between rounds; a finding reproduced on a dirty lane is not
# reproduced.
#
# Refuses any name that is not ripplev2_qa_<lane>, so it can never be aimed at
# `ripplev2` (the owner's, currently being recorded against), `ripplev2_qa`
# (the migrated source) or `ripplev2_qa_deploy` (the launch-shape rehearsal).
#
# ⛔ ROUND 3: no `docker exec … psql -U postgres` here either — see the header of
# createdb-lane.sh. The drop runs over TCP as `ripple_qa`, which OWNS the lane
# databases, so it needs no superuser: an owner may drop its own database, and
# `pg_terminate_backend` on a backend of the SAME role needs no elevation.
# ROUND 6: and the server it runs against is QA's own `ripple-qa-db` on 5434,
# not the owner's container — the guard refuses port 5433 for any Postgres URL.
set -euo pipefail

LANE="${1:-}"
if [ -z "$LANE" ] || ! printf '%s' "$LANE" | grep -qE '^[a-z][a-z0-9_]{0,30}$'; then
  echo "usage: $0 <lane>" >&2; exit 2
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

npx tsx "$HERE/lane-db.mts" drop "$LANE"
"$HERE/createdb-lane.sh" "$LANE"

# The stub keeps its armed knobs in memory across rounds. A lane that inherits
# the previous lane's lies manufactures findings — an audit arrived to find
# sheets.shortRows, oauth.tokenError=invalid_grant, rapidapi.status=402 and
# supabase 4xx still armed, and a healthy sheets append answering HTTP 500.
# Resetting the database without resetting the stub only resets half the round.
# env.sh derived QA_STUB_BASE from this lane's QA_STUB_PORT, so this resets
# THIS lane's stub and no other lane's.
STUB_BASE="${QA_STUB_BASE:-http://localhost:4100}"
if curl -fsS -X POST "$STUB_BASE/qa/reset" >/dev/null 2>&1; then
  echo "stub reset — knobs now:"
  curl -fsS "$STUB_BASE/qa/knobs" || true
  echo
else
  echo "(stub not answering on $STUB_BASE — nothing to reset)"
fi
