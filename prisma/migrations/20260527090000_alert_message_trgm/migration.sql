-- SystemAlert.message ILIKE search — add a pg_trgm GIN index so the
-- admin "search messages" filter doesn't sequential-scan the table once
-- alert volume crosses ~10k rows.
--
-- pg_trgm is enabled at the database level (Supabase has it available);
-- `CREATE EXTENSION IF NOT EXISTS` is idempotent.
--
-- gin_trgm_ops supports ILIKE / LIKE with leading-wildcard patterns,
-- which is what `where: { message: { contains: q, mode: "insensitive" } }`
-- compiles to in Prisma. Without this index that query is O(n).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "SystemAlert_message_trgm_idx"
  ON "SystemAlert" USING gin ("message" gin_trgm_ops);

COMMIT;
