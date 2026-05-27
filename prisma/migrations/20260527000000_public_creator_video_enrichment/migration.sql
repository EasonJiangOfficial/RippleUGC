-- Add LightReel-style enrichment columns to PublicCreatorVideo.
--
-- Why
-- ───
-- Phase 2 of the research-agent overhaul: until now only TrendVideo carried
-- transcript / hook / format / embedding / enrichedAt, so the Ask RAG agent
-- could never surface enriched popular-creator videos. Mirroring those columns
-- onto PublicCreatorVideo lets `worker/popular-creator-enrich.ts` flow batches
-- of un-enriched popular-creator videos through the SAME enrich.ts pipeline.
--
-- Additive + drift-safe
-- ─────────────────────
-- Every column is nullable; the existing `transcript TEXT NULL` column stays
-- as-is. Wrapped in a transaction and guarded with `IF NOT EXISTS` so a
-- partial replay (e.g., crashed migrate deploy that already added some
-- columns) cleanly resumes instead of erroring out.
--
-- pgvector extension is already enabled in 20260521_inspiration_trend_corpus —
-- no need to re-create it here. The vector column uses the same 1536
-- dimensionality as TrendVideo (text-embedding-3-small).

BEGIN;

ALTER TABLE "PublicCreatorVideo"
  ADD COLUMN IF NOT EXISTS "hook" TEXT,
  ADD COLUMN IF NOT EXISTS "format" VARCHAR,
  ADD COLUMN IF NOT EXISTS "embedding" vector(1536),
  ADD COLUMN IF NOT EXISTS "enrichedAt" TIMESTAMP(3);

-- `transcript` already exists on PublicCreatorVideo from the original
-- table definition — kept here only as a no-op safeguard for any drifted
-- environment that somehow dropped it.
ALTER TABLE "PublicCreatorVideo"
  ADD COLUMN IF NOT EXISTS "transcript" TEXT;

CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_enrichedAt_idx"
  ON "PublicCreatorVideo"("enrichedAt");

COMMIT;
