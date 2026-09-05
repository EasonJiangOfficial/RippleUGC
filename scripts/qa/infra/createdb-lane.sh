#!/usr/bin/env bash
# Create ripplev2_qa_<lane>, owned by ripple_qa, cloned from ripplev2_qa.
#
#   scripts/qa/infra/createdb-lane.sh boosted
#
# Cloning the migrated template instead of re-running 144 migrations is the
# whole reason each hunter can have its own database: a clone is ~1s, a
# migrate is minutes, and a lane that shares a database with another lane
# produces findings neither lane can reproduce.
#
# Runs psql INSIDE the ripple-v2-db container as the postgres superuser. That
# is deliberate: `ripple_qa` is NOT a superuser (it must not be — a superuser
# bypasses the REVOKE that keeps it out of the owner's `ripplev2`), so it
# cannot CREATE EXTENSION, and `vector`/`pg_trgm` come along with the template.
set -euo pipefail

LANE="${1:-}"
if [ -z "$LANE" ] || ! printf '%s' "$LANE" | grep -qE '^[a-z][a-z0-9_]{0,30}$'; then
  echo "usage: $0 <lane>   (lowercase letters, digits, underscore)" >&2
  exit 2
fi
CONTAINER="${QA_PG_CONTAINER:-ripple-v2-db}"
TEMPLATE="ripplev2_qa"
DB="ripplev2_qa_${LANE}"

psql() { docker exec -i "$CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 "$@"; }

if [ "$(psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB}'")" = "1" ]; then
  echo "$DB already exists — use scripts/qa/infra/reset-lane-db.sh $LANE to rebuild it"
  exit 0
fi

# A template cannot be cloned while anything is connected to it.
psql -tAc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMPLATE}' AND pid <> pg_backend_pid()" >/dev/null
psql -c "CREATE DATABASE \"${DB}\" TEMPLATE \"${TEMPLATE}\" OWNER ripple_qa"
echo "created ${DB} from ${TEMPLATE}, owner ripple_qa"
psql -d "$DB" -tAc "SELECT '  migrations: '||count(*)||'   extensions: '||(SELECT string_agg(extname,',' ORDER BY extname) FROM pg_extension) FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL"
echo
echo "Point a lane at it with:"
echo "  . scripts/qa/infra/env.sh"
echo "  export DATABASE_URL=\"\${DATABASE_URL%/ripplev2_qa}/${DB}\" DIRECT_URL=\"\$DATABASE_URL\""
