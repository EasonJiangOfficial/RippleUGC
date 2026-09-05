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
# ⚠️ NOT ripplev2_qa. Cloning from the database lanes actually RUN ON meant
# this script had to `pg_terminate_backend` every connection to it first — and
# that killed the running lane: creating a second lane while the QA app and
# worker were up printed repeated
#   prisma:error … FATAL: terminating connection due to administrator command
# into worker.log and dropped the worker's Prisma pool mid-round.
# ripplev2_qa_template exists to be cloned and nothing else: no app, no worker
# and no lane ever connects to it (env.sh/up.sh and the guard all refuse it),
# so there is never a backend on it to terminate.
TEMPLATE="ripplev2_qa_template"
SOURCE="ripplev2_qa"
DB="ripplev2_qa_${LANE}"

psql() { docker exec -i "$CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 "$@"; }

if [ "$LANE" = "template" ]; then
  echo "refusing: ripplev2_qa_template is the clone source, never a lane." >&2
  exit 2
fi

if [ "$(psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB}'")" = "1" ]; then
  echo "$DB already exists — use scripts/qa/infra/reset-lane-db.sh $LANE to rebuild it"
  exit 0
fi

# One-time: mint the template from the migrated ripplev2_qa. This is the ONLY
# moment anything is terminated, and it refuses to do even that while a lane is
# connected — the whole point of the template is that a later lane creation
# never has to.
if [ "$(psql -tAc "SELECT 1 FROM pg_database WHERE datname='${TEMPLATE}'")" != "1" ]; then
  BUSY="$(psql -tAc "SELECT count(*) FROM pg_stat_activity WHERE datname='${SOURCE}'")"
  if [ "$BUSY" != "0" ]; then
    echo "⛔ ${TEMPLATE} does not exist yet and ${SOURCE} has ${BUSY} live connection(s)." >&2
    echo "   Minting the template would kill them. Run scripts/qa/infra/down.sh first, then re-run this." >&2
    exit 1
  fi
  echo "minting ${TEMPLATE} from ${SOURCE} (one time; nothing ever connects to it again)"
  psql -c "CREATE DATABASE \"${TEMPLATE}\" TEMPLATE \"${SOURCE}\" OWNER ripple_qa"
fi

psql -c "CREATE DATABASE \"${DB}\" TEMPLATE \"${TEMPLATE}\" OWNER ripple_qa"
echo "created ${DB} from ${TEMPLATE}, owner ripple_qa"
psql -d "$DB" -tAc "SELECT '  migrations: '||count(*)||'   extensions: '||(SELECT string_agg(extname,',' ORDER BY extname) FROM pg_extension) FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL"
echo
echo "Point a lane at it with:"
echo "  . scripts/qa/infra/env.sh"
echo "  export DATABASE_URL=\"\${DATABASE_URL%/ripplev2_qa}/${DB}\" DIRECT_URL=\"\$DATABASE_URL\""
