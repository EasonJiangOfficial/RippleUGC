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
set -euo pipefail

LANE="${1:-}"
if [ -z "$LANE" ] || ! printf '%s' "$LANE" | grep -qE '^[a-z][a-z0-9_]{0,30}$'; then
  echo "usage: $0 <lane>" >&2; exit 2
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
cd "$ROOT"
if [ -z "${QA_GUARD:-}" ]; then
  # shellcheck disable=SC1091
  . "$HERE/env.sh"
fi

npx tsx "$HERE/lane-db.mts" drop "$LANE"
"$HERE/createdb-lane.sh" "$LANE"

# The stub keeps its armed knobs in memory across rounds. A lane that inherits
# the previous lane's lies manufactures findings — an audit arrived to find
# sheets.shortRows, oauth.tokenError=invalid_grant, rapidapi.status=402 and
# supabase 4xx still armed, and a healthy sheets append answering HTTP 500.
# Resetting the database without resetting the stub only resets half the round.
STUB_BASE="${QA_STUB_BASE:-http://localhost:4100}"
if curl -fsS -X POST "$STUB_BASE/qa/reset" >/dev/null 2>&1; then
  echo "stub reset — knobs now:"
  curl -fsS "$STUB_BASE/qa/knobs" || true
  echo
else
  echo "(stub not answering on $STUB_BASE — nothing to reset)"
fi
