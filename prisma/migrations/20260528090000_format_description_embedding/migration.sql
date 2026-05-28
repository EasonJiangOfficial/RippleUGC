-- Structural format dedup — add a pgvector embedding for TrendingFormat
-- name+description identity. This covers MANUAL and auto-generated rows so
-- post-LLM discovery can compare template/mechanic, not only video-topic
-- cluster centroids.

BEGIN;

ALTER TABLE "TrendingFormat"
  ADD COLUMN IF NOT EXISTS "descriptionEmbedding" vector(1536) NULL;

COMMIT;

DO $$
BEGIN
  IF (SELECT COUNT(*) FROM "TrendingFormat" WHERE "descriptionEmbedding" IS NOT NULL) > 0 THEN
    BEGIN
      CREATE INDEX IF NOT EXISTS "TrendingFormat_descriptionEmbedding_ivfflat_idx"
        ON "TrendingFormat" USING ivfflat ("descriptionEmbedding" vector_cosine_ops) WITH (lists = 100);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'TrendingFormat descriptionEmbedding ivfflat index creation skipped: %', SQLERRM;
    END;
  ELSE
    RAISE NOTICE 'TrendingFormat has 0 description embeddings — skipping ivfflat index creation';
  END IF;
END
$$;
