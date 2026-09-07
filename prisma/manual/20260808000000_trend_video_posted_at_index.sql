-- ═══════════════════════════════════════════════════════════════════════════
-- MANUAL MIGRATION — NOT APPLIED. NOT UNDER prisma/migrations/. ON PURPOSE.
--
-- Adds a plain btree on "TrendVideo"."postedAt" for the Ask agent's new TIME
-- WINDOW predicate.
--
-- ── WHAT ADDED THE PREDICATE ───────────────────────────────────────────────
--   Owner report, 2026-08: *"if I ask for formats this week it should
--   understand that I mean only formats this current week, it shouldnt be
--   referencing things weeks ago or months ago"* — asked for "the trending
--   formats this week" and got citation cards reading "trending 2mo ago".
--   lib/inspiration/ask-time.ts now parses the phrase into a bounded local
--   window and lib/inspiration/search.ts#searchTrendVideos turns it into
--   `"postedAt" >= $1 AND "postedAt" < $2` (SearchFilters#postedAfter /
--   #postedBefore) in the pgvector retrieval query.
--
-- ── WHY THE EXISTING INDEXES DO NOT COVER IT ───────────────────────────────
--   "TrendVideo" already carries @@index([nicheId, postedAt]) — a COMPOSITE
--   whose leading column is nicheId. The Ask path frequently runs with NO niche
--   filter at all (the panel posts free text; the niche is optional), and a
--   btree cannot be range-scanned on its SECOND column without an equality on
--   the first, so that index does nothing for an unniched window query. Every
--   other index on the table leads with a different column
--   (enrichedAt / [nicheId, format] / [unEnrichable, enrichedAt] / postUrl /
--   the ivfflat vector index).
--
--   Sibling tables already have the equivalent: "PublicCreatorVideo" carries a
--   standalone @@index([postedAt]), which is exactly what the Ask keyword
--   fallback's new `postedAt: { gte, lt }` filter uses. This is the missing
--   twin of that index on the vector corpus.
--
-- ── THIS IS AN OPTIMISATION, NOT A CORRECTNESS REQUIREMENT ─────────────────
--   The feature is CORRECT without it — the predicate is in the WHERE clause
--   either way and Postgres will simply filter during the scan. Nothing waits
--   on this file, and it is deliberately safe to never apply. It is written
--   because "this week" is a highly selective predicate over a corpus that only
--   grows, and giving the planner the option to use it before sorting is the
--   difference between reading a week of rows and reading the table.
--
-- ── WHO APPLIES IT ─────────────────────────────────────────────────────────
--   The owner, by hand. Do NOT move this file into prisma/migrations/.
--
-- ── WHY IT CANNOT LIVE IN prisma/migrations/ ───────────────────────────────
--   package.json#scripts.build runs `prisma migrate deploy` on every production
--   Vercel build, and the classic engine wraps each migration.sql in ONE
--   database transaction. Postgres rejects CREATE INDEX CONCURRENTLY inside a
--   transaction block unconditionally (25001), so a migration folder holding
--   this statement would hard-fail that build the moment it merged and then
--   P3009-block every later deploy until someone ran `prisma migrate resolve`
--   by hand. Same precedent as
--   prisma/manual/20260803000000_public_creator_video_embedding_ivfflat.sql and
--   prisma/migrations/20260725000000_transcript_cache_source_index; see
--   prisma/manual/README.md for the repo policy this follows.
--
--   Dropping CONCURRENTLY to make it deploy-safe is not acceptable: a plain
--   CREATE INDEX takes a SHARE lock that blocks every write to "TrendVideo" for
--   the whole build, and worker/trend-ingest.ts + worker/trend-enrich.ts write
--   to that table continuously.
--
--   NOTE for whoever later regenerates the schema: the matching
--   `@@index([postedAt])` line is deliberately NOT added to
--   prisma/schema.prisma's TrendVideo block yet. Adding it there would make
--   `prisma migrate dev` author a NORMAL (transactional, write-blocking)
--   migration for the same index on the next schema change, which is precisely
--   what this file exists to avoid. Add it in the same change that records this
--   index as applied.
--
-- ── HOW TO APPLY ───────────────────────────────────────────────────────────
--   Use $DIRECT_URL — the port-5432 SESSION-mode connection string
--   prisma/schema.prisma declares as `directUrl`. Do NOT use $DATABASE_URL:
--   that is the port-6543 pgbouncer/Supavisor TRANSACTION-pooling endpoint, and
--   CREATE INDEX CONCURRENTLY needs a session that survives between its own
--   internal transactions, which transaction pooling does not provide.
--
--     psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
--       -f prisma/manual/20260808000000_trend_video_posted_at_index.sql
--
--   ON_ERROR_STOP=1 matters: it is what makes the guard block below stop the
--   script instead of merely printing.
--
-- ── HOW TO VERIFY ──────────────────────────────────────────────────────────
--     SELECT indexname, indisvalid
--     FROM pg_indexes JOIN pg_class c ON c.relname = indexname
--     JOIN pg_index i ON i.indexrelid = c.oid
--     WHERE tablename = 'TrendVideo' AND indexname = 'TrendVideo_postedAt_idx';
--
--   Expect exactly one row with indisvalid = true.
--
-- ── HOW TO CLEAN UP A HALF-FINISHED BUILD ──────────────────────────────────
--   A CONCURRENTLY build that is interrupted leaves an INVALID index behind
--   which is never used but still costs write time. Drop it (also concurrently)
--   and re-run this file:
--
--     DROP INDEX CONCURRENTLY IF EXISTS "TrendVideo_postedAt_idx";
--
-- ═══════════════════════════════════════════════════════════════════════════

CREATE INDEX CONCURRENTLY IF NOT EXISTS "TrendVideo_postedAt_idx"
  ON "TrendVideo" ("postedAt");

-- Fail loudly if the build did not actually land or landed INVALID, rather than
-- reporting success for an index the planner will never use. Matches the guard
-- style of the ivfflat runbook in this directory.
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_index i ON i.indexrelid = c.oid
    WHERE c.relname = 'TrendVideo_postedAt_idx' AND i.indisvalid
  ) THEN
    RAISE EXCEPTION
      'TrendVideo_postedAt_idx is missing or INVALID — a CONCURRENTLY build was interrupted. Run DROP INDEX CONCURRENTLY IF EXISTS "TrendVideo_postedAt_idx"; and re-run this file.';
  END IF;
END
$guard$;
