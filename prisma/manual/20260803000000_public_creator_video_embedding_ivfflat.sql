-- ═══════════════════════════════════════════════════════════════════════════
-- MANUAL MIGRATION — NOT APPLIED. NOT UNDER prisma/migrations/. ON PURPOSE.
--
-- Creates the pgvector ivfflat index on "PublicCreatorVideo"."embedding" that
-- prisma/migrations/20260717000000_baseline (~L3984-3993) intends to build but
-- never actually has.
--
-- ── VERIFIED READ-ONLY AGAINST PRODUCTION, 2026-08-08 ──────────────────────
--   SELECT tablename, indexname FROM pg_indexes WHERE indexdef ILIKE '%ivfflat%';
--     -> "TrendVideo" | "TrendVideo_embedding_idx"      <- the ONLY one that exists
--
--   "PublicCreatorVideo": 17,821 rows, 17,108 with an embedding, ZERO vector
--   indexes. "TrendVideo_embedding_ivfflat_idx" and
--   "TrendingFormat_descriptionEmbedding_ivfflat_idx" are missing too — same
--   cause: the baseline's DO-block skips an ivfflat build when the table is
--   empty at migrate-deploy time (older pgvector hard-errors with "training set
--   too small"), every table was empty on the fresh baseline, and nothing ever
--   came back to build them once the corpus grew.
--
-- ── WHO APPLIES IT ─────────────────────────────────────────────────────────
--   The owner, by hand. Do NOT move this file into prisma/migrations/.
--
-- ── WHY IT CANNOT LIVE IN prisma/migrations/ ───────────────────────────────
--   package.json#scripts.build runs `prisma migrate deploy` automatically on
--   every production Vercel build, and the classic engine wraps each
--   migration.sql in ONE database transaction. Postgres rejects CREATE INDEX
--   CONCURRENTLY inside any transaction block unconditionally (25001), so a
--   migration folder holding this statement would hard-fail that build the
--   moment it merged and then P3009-block every later deploy until someone ran
--   `prisma migrate resolve` by hand. This repo already documented that trap in
--   prisma/migrations/20260725000000_transcript_cache_source_index/migration.sql
--   and 20260724130000_transcript_cache; this file follows the same precedent.
--
--   Dropping CONCURRENTLY to make it deploy-safe is NOT an acceptable
--   alternative here: a plain CREATE INDEX takes a SHARE lock that blocks every
--   write to "PublicCreatorVideo" for the whole build, and an ivfflat build over
--   17k x 1536-dimension vectors with production's maintenance_work_mem (32 MB)
--   is not instant. worker/popular-creator-daily-sync.ts and
--   worker/popular-creator-enrich.ts write to that table continuously.
--
-- ── HOW TO APPLY ───────────────────────────────────────────────────────────
--   Use $DIRECT_URL — the variable prisma/schema.prisma:8 declares as
--   `directUrl` and that .env.example / docs/DEPLOYMENT.md define. It is the
--   port-5432 connection string. Do NOT use $DATABASE_URL: that is the port
--   6543 pgbouncer/Supavisor TRANSACTION-pooling endpoint, and CREATE INDEX
--   CONCURRENTLY needs a session that survives between its internal
--   transactions, which transaction pooling does not give it.
--
--   (Both URLs point at a `*.pooler.supabase.com` host in this project — see
--   docs/RUNBOOK.md "Manual run". The port is what distinguishes them: 5432 is
--   session mode, i.e. a dedicated backend for the life of the connection,
--   which is what CONCURRENTLY requires. So "$DIRECT_URL looks like a pooler
--   URL" is expected and is not a reason to go hunting for another one.)
--
--     psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
--       -f prisma/manual/20260803000000_public_creator_video_embedding_ivfflat.sql
--
--   ON_ERROR_STOP=1 matters: it is what makes the guard block below actually
--   stop the script instead of merely printing.
--
--   Afterwards, confirm the index is VALID (a CONCURRENTLY build that fails
--   part-way leaves an INVALID index behind that the planner ignores but that
--   still costs write amplification):
--
--     SELECT c.relname, i.indisvalid
--       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--      WHERE c.relname = 'PublicCreatorVideo_embedding_ivfflat_idx';
--
--   If indisvalid = false, clean up before retrying:
--
--     DROP INDEX CONCURRENTLY IF EXISTS "PublicCreatorVideo_embedding_ivfflat_idx";
--
-- ── BEHAVIOUR WARNING: THIS INDEX MAKES MATCHING QUERIES APPROXIMATE ────────
--   An ivfflat scan probes `ivfflat.probes` cells out of `lists` (production
--   has ivfflat.probes = 1, lists = 100 here) and CAN MISS true nearest
--   neighbours. It is a recall/latency trade, not a free speed-up.
--
--   Applying this today is behaviour-NEUTRAL, because the only plan shape that
--   can use an ivfflat index is `ORDER BY <col> <=> <const> LIMIT n`, and no
--   query in this repo orders by "PublicCreatorVideo"."embedding".
--   In particular lib/inspiration/format-discovery.ts does NOT: its neighbour
--   search is a `WHERE (a.embedding <=> b.embedding) <= <distance>` self-join,
--   an EXACT scan that no ivfflat index can serve. That is deliberate — cluster
--   membership drives the public Inspiration "formats" feature, so it must not
--   silently become approximate.
--
--   The moment someone adds `ORDER BY embedding <=> ... LIMIT n` against this
--   table, that query becomes approximate. Note lib/inspiration/search.ts
--   ALREADY has that shape against "TrendVideo" (its relevance ordering is
--   `ORDER BY "distance" ASC LIMIT n`, and `distance` is the aliased
--   `"embedding" <=> $const` target-list expression, which the planner resolves
--   back to the same ordering operator), and "TrendVideo" DOES have an ivfflat
--   index — so TrendVideo semantic search is already approximate in production.
-- ═══════════════════════════════════════════════════════════════════════════

-- Guard — same intent as the baseline's DO-block (an ivfflat build on an empty
-- or tiny table either errors on older pgvector or produces an index whose
-- lists are too sparse to mean anything). It is a SEPARATE statement rather
-- than a wrapper because CREATE INDEX CONCURRENTLY cannot be nested inside a
-- PL/pgSQL block either.
DO $$
DECLARE
  embedded bigint;
BEGIN
  SELECT count(*) INTO embedded
    FROM "PublicCreatorVideo"
   WHERE "embedding" IS NOT NULL;

  IF embedded < 1000 THEN
    RAISE EXCEPTION
      'refusing to build ivfflat on "PublicCreatorVideo": only % embedded row(s); WITH (lists = 100) needs a materially larger training set (production had 17,108 on 2026-08-08)',
      embedded;
  END IF;

  RAISE NOTICE 'building ivfflat over % embedded "PublicCreatorVideo" rows', embedded;
END
$$;

-- Index name and `lists` deliberately match the baseline's intent verbatim
-- (prisma/migrations/20260717000000_baseline ~L3986-3987) so that, once this is
-- applied, the database matches what the committed migration chain claims.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "PublicCreatorVideo_embedding_ivfflat_idx"
  ON "PublicCreatorVideo" USING ivfflat ("embedding" vector_cosine_ops)
  WITH (lists = 100);
