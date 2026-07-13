-- Ultra viral-script P1 (durable viral pool + 90-day dedupe): provenance for
-- picks the script-drop engine drew from the NEW niche-matched viral pool
-- tier whose enriched `format` label matched a currently-published
-- TrendingFormat for the campaign's niche.
--
-- ADDITIVE-ONLY: one new NULLABLE column, no DEFAULT, no backfill, no FK
-- (loose reference — same pattern as `referenceVideoId`: a TrendingFormat can
-- be unpublished/deleted by an admin without cascading into a creator's
-- post). Existing rows read null; pre-P1 tier-1/tier-2 picks stay null
-- forever (they were never format-matched). Drift-safe (IF NOT EXISTS) —
-- roll-forward only.

ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "trendingFormatId" TEXT;

CREATE INDEX IF NOT EXISTS "ScheduledPost_trendingFormatId_idx"
  ON "ScheduledPost"("trendingFormatId");
