# `prisma/manual/` — SQL the owner applies by hand

Files here are **NOT** applied by `prisma migrate deploy` and must never be
moved into `prisma/migrations/`.

`package.json#scripts.build` runs `prisma migrate deploy` automatically on every
production Vercel build. Postgres rejects `CREATE INDEX CONCURRENTLY` inside a
transaction block unconditionally (25001), so a migration that lands in one
hard-fails that build and then P3009-blocks every later deploy.

Precisely: Prisma submits each `migration.sql` via the simple-query protocol, and
Postgres implicitly wraps a query message only when it carries MULTIPLE
statements. So a strictly single-statement `CREATE INDEX CONCURRENTLY` migration
can in fact succeed — but this runbook needs a `DO` guard block ALONGSIDE the
index, which makes it multi-statement, and therefore transactional, and therefore
fatal. Rather than depend on that subtlety holding for every future file, this
directory is a deliberate, CONSERVATIVE REPO POLICY: concurrent index builds live
here and are applied by hand. The guard below enforces the policy, not a Prisma
limitation. `prisma/migrations/20260725000000_transcript_cache_source_index/migration.sql`
documents that trap at length; this directory is where the statements it says to
"run by hand against production" actually live, instead of only existing inside
a comment.

Each file carries its own header: what it does, why it is here rather than in
`prisma/migrations/`, the exact command to run it, how to verify it, and how to
clean up a half-finished `CONCURRENTLY` build.

`prisma/__tests__/manual-sql-concurrent-index.test.ts` guards the arrangement:
no file under `prisma/migrations/` may contain a real (non-comment)
`CONCURRENTLY` statement, and every file here must actually use one.
