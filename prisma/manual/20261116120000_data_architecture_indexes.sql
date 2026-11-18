-- ═══════════════════════════════════════════════════════════════════════════
-- MANUAL MIGRATION. NOT UNDER prisma/migrations/. ON PURPOSE.
--
-- Builds, with no write lock, the seven indexes that
-- prisma/migrations/20261116120000_data_architecture_indexes/migration.sql
-- creates the plain way. Same names, same columns, same order. See that file
-- and docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md for why each one exists.
--
-- ── WHEN TO RUN IT ─────────────────────────────────────────────────────────
--   BEFORE the branch that carries the migration reaches production. The
--   migration then finds all seven indexes (IF NOT EXISTS) and builds nothing.
--   It still takes and releases the seven SHARE locks in milliseconds:
--   Postgres locks the table before it checks the name.
--
--   It is safe to skip. The migration then builds the indexes itself under
--   SHARE locks, in ONE transaction: reads continue, and writes to each table
--   wait from its build until the whole migration commits. Production,
--   2026-11-18, cold cache: about 7.6 s in all, 5.5 s of it
--   "PublicCreatorVideo" and 1.7 s "TrendVideo"; about 0.15 s warm. The
--   migration builds those two first and the publish tables ("ScheduledPost",
--   "PostTarget") last, so the publish tables wait milliseconds, not seconds.
--   worker/popular-creator-daily-sync.ts, worker/popular-creator-enrich.ts and
--   worker/trend-ingest.ts write to the big tables all day. Running this file
--   first is how that wait is avoided.
--
--   IF NOT EXISTS matches by NAME only. An INVALID index left by an interrupted
--   run of this file is skipped by the migration, and the ledger still records
--   success. The read-only check below (also the runbook's "After the deploy")
--   is what catches it: run it after this file AND after the deploy.
--
-- ── WHY IT CANNOT LIVE IN prisma/migrations/ ───────────────────────────────
--   `prisma migrate deploy` runs on every production build and sends each
--   migration.sql as one multi-statement transaction. Postgres refuses CREATE
--   INDEX CONCURRENTLY inside a transaction block (25001), so that build would
--   fail and then P3009-block every later deploy. prisma/manual/README.md is
--   the repo policy; prisma/__tests__/manual-sql-concurrent-index.test.ts
--   enforces it.
--
-- ── HOW TO APPLY ───────────────────────────────────────────────────────────
--   Use $DIRECT_URL, the port-5432 SESSION-mode connection string that
--   prisma/schema.prisma declares as `directUrl`. Do NOT use $DATABASE_URL:
--   that is the port-6543 transaction-pooling endpoint, and a concurrent build
--   needs one session for its whole life.
--
--     psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
--       -f prisma/manual/20261116120000_data_architecture_indexes.sql
--
--   ON_ERROR_STOP=1 matters: it is what makes the guard block at the end stop
--   the script instead of only printing.
--
-- ── HOW TO VERIFY (read-only) ──────────────────────────────────────────────
--     SELECT c.relname, i.indisvalid
--       FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
--      WHERE c.relname IN (
--        'PostTarget_status_idx', 'ScheduledPost_status_videoId_idx',
--        'UnifiedVideo_videoId_idx', 'Notification_type_idx',
--        'TrendVideoMetric_capturedAt_idx', 'TrendVideo_createdAt_id_idx',
--        'PublicCreatorVideo_createdAt_id_idx')
--      ORDER BY 1;
--
--   Expect seven rows, each with indisvalid = true.
--
-- ── HOW TO CLEAN UP A HALF-FINISHED BUILD ──────────────────────────────────
--   An interrupted concurrent build leaves an INVALID index: the planner never
--   uses it, writes still pay for it, and IF NOT EXISTS (here and in the
--   migration) then skips it. The guard block below names it. Drop that one
--   index, also concurrently, and run this file again:
--
--     DROP INDEX CONCURRENTLY IF EXISTS "<the name the guard printed>";
--
-- ═══════════════════════════════════════════════════════════════════════════

CREATE INDEX CONCURRENTLY IF NOT EXISTS "PublicCreatorVideo_createdAt_id_idx"
  ON "PublicCreatorVideo" ("createdAt" DESC, "id" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "TrendVideo_createdAt_id_idx"
  ON "TrendVideo" ("createdAt" DESC, "id" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "TrendVideoMetric_capturedAt_idx"
  ON "TrendVideoMetric" ("capturedAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Notification_type_idx"
  ON "Notification" ("type");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "UnifiedVideo_videoId_idx"
  ON "UnifiedVideo" ("videoId");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "ScheduledPost_status_videoId_idx"
  ON "ScheduledPost" ("status", "videoId");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "PostTarget_status_idx"
  ON "PostTarget" ("status");

-- Fail loudly when an index is missing or INVALID, instead of reporting success
-- for an index the planner will never use.
DO $guard$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(want.name, ', ') INTO bad
    FROM unnest(ARRAY[
      'PostTarget_status_idx', 'ScheduledPost_status_videoId_idx',
      'UnifiedVideo_videoId_idx', 'Notification_type_idx',
      'TrendVideoMetric_capturedAt_idx', 'TrendVideo_createdAt_id_idx',
      'PublicCreatorVideo_createdAt_id_idx']) AS want(name)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
      WHERE c.relname = want.name AND i.indisvalid);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION
      'Missing or INVALID index(es): %. For each one run DROP INDEX CONCURRENTLY IF EXISTS "<name>"; then run this file again.', bad;
  END IF;
END
$guard$;
