#!/usr/bin/env bash
# Drop and re-clone ripplev2_qa_<lane> from the ripplev2_qa template.
#
#   scripts/qa/infra/reset-lane-db.sh boosted
#
# A hunt round leaves a lane's data in a state the next round's repro cannot
# assume. Reset between rounds; a finding reproduced on a dirty lane is not
# reproduced.
#
# Refuses any name that is not ripplev2_qa_<lane>, so it can never be aimed at
# `ripplev2` (the owner's, currently being recorded against), `ripplev2_qa`
# (the template every lane is cloned from) or `ripplev2_qa_deploy` (the
# launch-shape rehearsal, expensive to rebuild).
set -euo pipefail

LANE="${1:-}"
if [ -z "$LANE" ] || ! printf '%s' "$LANE" | grep -qE '^[a-z][a-z0-9_]{0,30}$'; then
  echo "usage: $0 <lane>" >&2; exit 2
fi
if [ "$LANE" = "deploy" ]; then
  echo "refusing: ripplev2_qa_deploy is the launch-shape rehearsal. Rebuild it with build-deploy-db.mts." >&2
  exit 2
fi
CONTAINER="${QA_PG_CONTAINER:-ripple-v2-db}"
DB="ripplev2_qa_${LANE}"

docker exec -i "$CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${DB}' AND pid <> pg_backend_pid()" >/dev/null
docker exec -i "$CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${DB}\""
echo "dropped ${DB}"
"$(dirname "$0")/createdb-lane.sh" "$LANE"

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
