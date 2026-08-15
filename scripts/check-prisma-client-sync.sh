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

# Walk up from cwd the same way Node's module resolution would when a script
# in this tree does `require('@prisma/client')` or runs `prisma generate` —
# looking for a directory that OWNS a real install (a literal package.json
# for the package, not just a node_modules directory: an agent worktree has
# a node_modules dir with only .cache/.vite in it, no @prisma/client, so a
# naive `[ -d node_modules ]` test would wrongly call it "owned").
resolve_prisma_client_dir() {
  local dir="$PWD"
  while :; do
    if [ -f "$dir/node_modules/@prisma/client/package.json" ]; then
      printf '%s\n' "$dir/node_modules/@prisma/client"
      return 0
    fi
    [ "$dir" = "/" ] && return 1
    dir="$(dirname "$dir")"
  done
}

# Does THIS worktree own its own Prisma client, or would `prisma generate`
# resolve up and write into some OTHER tree's node_modules? Check this
# BEFORE anything else — every remediation message below depends on it.
if [ ! -f "$PWD/node_modules/@prisma/client/package.json" ]; then
  RESOLVED="$(resolve_prisma_client_dir || true)"
  echo "This worktree ($PWD) has no Prisma client of its own — there is no" >&2
  echo "node_modules/@prisma/client here, only (at most) an empty node_modules." >&2
  if [ -n "$RESOLVED" ]; then
    echo "Do NOT run 'npx prisma generate' here: Node's module resolution would" >&2
    echo "walk up and WRITE INTO the client at:" >&2
    echo "  $RESOLVED" >&2
    echo "...silently overwriting whatever branch/worktree that install actually belongs to." >&2
  else
    echo "No node_modules/@prisma/client was found anywhere above this directory" >&2
    echo "either, so 'prisma generate' would fail outright here rather than corrupt" >&2
    echo "another tree — but it still won't produce a usable client in THIS one." >&2
  fi
  echo "Fix: run 'npm ci' in THIS worktree so it has its own install, or run this" >&2
  echo "check/build from a worktree that already owns its Prisma client." >&2
  exit 1
fi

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
