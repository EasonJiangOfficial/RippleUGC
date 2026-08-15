#!/usr/bin/env bash
# Guards against the recurring "wrong branch's Prisma client" corruption:
# when `prisma generate` runs in a worktree with no node_modules of its own
# (e.g. an agent worktree under .claude/worktrees/), Node's module resolution
# walks UP and writes that branch's schema into a DIFFERENT worktree's
# node_modules/.prisma/client — surfacing later as ~20 confusing tsc errors
# instead of one clear message here.
#
# Usage: scripts/check-prisma-client-sync.sh [schema] [client-schema]
# Defaults assume you're running from the worktree root.
set -euo pipefail
SCHEMA="${1:-prisma/schema.prisma}"
CLIENT_SCHEMA="${2:-node_modules/.prisma/client/schema.prisma}"

if [ ! -f "$CLIENT_SCHEMA" ]; then
  echo "No generated Prisma client at $CLIENT_SCHEMA — run 'npx prisma generate'." >&2
  exit 1
fi
if [ ! -f "$SCHEMA" ]; then
  echo "No schema found at $SCHEMA." >&2
  exit 1
fi

# prisma reformats column alignment AND reorders/reflows some attributes
# (e.g. @@index placement, block-comment wrapping) when it embeds the schema
# into the client, so even a whitespace-normalized byte diff false-positives
# in a healthy state. Strip comments, split into tokens, sort — this only
# cares whether the same identifiers/attributes exist, not their formatting
# or order.
norm() {
  perl -0777 -pe 's{/\*.*?\*/}{}gs' "$1" \
    | sed -e 's://.*$::' \
    | tr -s '[:space:]' '\n' \
    | sed '/^$/d' \
    | sort
}

if [ "$(norm "$SCHEMA")" != "$(norm "$CLIENT_SCHEMA")" ]; then
  echo "PRISMA CLIENT OUT OF SYNC" >&2
  echo "  source schema:     $SCHEMA" >&2
  echo "  generated client:  $CLIENT_SCHEMA" >&2
  echo "These don't match. The generated client was likely written by a DIFFERENT" >&2
  echo "worktree/branch's 'prisma generate' resolving up into this tree's node_modules." >&2
  echo "Fix: run 'npx prisma generate' from this worktree ($(pwd))." >&2
  exit 1
fi

echo "prisma client matches $SCHEMA"
