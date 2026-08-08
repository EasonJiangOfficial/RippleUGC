# `prisma/manual/` — SQL the owner applies by hand

Files here are **NOT** applied by `prisma migrate deploy` and must never be
moved into `prisma/migrations/`.

`package.json#scripts.build` runs `prisma migrate deploy` automatically on every
production Vercel build, and the classic migrate engine wraps each
`migration.sql` in one database transaction. Postgres rejects
`CREATE INDEX CONCURRENTLY` inside a transaction block unconditionally (25001),
so a migration folder containing one hard-fails that build and then P3009-blocks
every later deploy. `prisma/migrations/20260725000000_transcript_cache_source_index/migration.sql`
documents that trap at length; this directory is where the statements it says to
"run by hand against production" actually live, instead of only existing inside
a comment.

Each file carries its own header: what it does, why it is here rather than in
`prisma/migrations/`, the exact command to run it, how to verify it, and how to
clean up a half-finished `CONCURRENTLY` build.

`prisma/__tests__/manual-sql-concurrent-index.test.ts` guards the arrangement:
no file under `prisma/migrations/` may contain a real (non-comment)
`CONCURRENTLY` statement, and every file here must actually use one.
