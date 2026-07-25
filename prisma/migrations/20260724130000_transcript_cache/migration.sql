-- Cross-table transcript cache + harvest-probe indexes (see
-- lib/inspiration/media-key.ts, lib/inspiration/transcript-lookup.ts).
--
-- Why: the same real-world Instagram/TikTok post exists as rows in MORE THAN
-- ONE table (TrendVideo, PublicCreatorVideo) and even multiple times WITHIN
-- one table (a production audit found 5,500 duplicate (creatorId, postUrl)
-- groups in PublicCreatorVideo, ~31%, caused by Instagram's 19-digit media
-- ids losing precision as JS numbers on ingest). Each duplicate was being
-- transcribed independently, paying repeatedly for identical audio.
--
-- TranscriptCache is keyed on `mediaKey` = "<Platform>:<urlDerivedId>" —
-- derived from postUrl via lib/inspiration/media-key.ts, NEVER from the
-- (corrupted) platformVideoId column. Purely ADDITIVE: one new table + two
-- new indexes on existing tables, no ALTER/DROP of any existing column.
--
-- NEVER run this against any DB from an agent session — it lands via the
-- normal deploy path only.

-- CreateTable
CREATE TABLE "TranscriptCache" (
    "id"         TEXT NOT NULL,
    "mediaKey"   TEXT NOT NULL,
    "platform"   "Platform" NOT NULL,
    "transcript" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId"   TEXT NOT NULL,
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"  TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TranscriptCache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptCache_mediaKey_key" ON "TranscriptCache"("mediaKey");

-- CreateIndex
CREATE INDEX "TranscriptCache_platform_idx" ON "TranscriptCache"("platform");

-- Row-Level Security: enable RLS on the new table inline (docs/SECURITY.md —
-- "New tables MUST get RLS"; the catalog-wide catch-up migrations only cover
-- tables that existed when THEY ran, so a table created here needs its own
-- block or it deploys exposed via the Supabase anon PostgREST API).
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'TranscriptCache');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'TranscriptCache');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'TranscriptCache');
  END IF;
END $$;

-- ─── Harvest-probe indexes (lib/inspiration/transcript-lookup.ts) ──────────
-- The cache-table lookup above starts EMPTY, but the existing corpus already
-- holds thousands of paid-for transcripts. The harvest probe does an exact
-- `postUrl IN (<canonical variants>)` lookup across both large tables before
-- falling through to a fresh ASR call — index postUrl on each so that lookup
-- stays cheap instead of a sequential scan.
--
-- OPS NOTE: `CREATE INDEX IF NOT EXISTS` below runs inside the normal
-- migration transaction, which briefly locks each table. `CREATE INDEX
-- CONCURRENTLY` cannot run inside a transaction block (Postgres rejects it),
-- so on the LIVE database — both tables are large — ops should instead apply
-- these two by hand, OUTSIDE a transaction, before/independent of this
-- migration:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "TrendVideo_postUrl_idx" ON "TrendVideo"("postUrl");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "PublicCreatorVideo_postUrl_idx" ON "PublicCreatorVideo"("postUrl");
-- If ops runs the CONCURRENTLY versions first, the plain statements below
-- become no-ops (IF NOT EXISTS) when this migration replays.

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrendVideo_postUrl_idx" ON "TrendVideo"("postUrl");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_postUrl_idx" ON "PublicCreatorVideo"("postUrl");
