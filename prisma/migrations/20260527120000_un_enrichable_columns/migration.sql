-- Add un-enrichable tracking columns to PublicCreatorVideo + TrendVideo.
--
-- Why
-- ───
-- Post-mortem #2: the enrichment workers filter only by `enrichedAt IS NULL`
-- and silently re-scan rows whose `mediaUrl` is permanently missing (deleted
-- posts, private accounts, scraper edge cases). Those rows never transition
-- to a "stop trying" state, so they sit in the queue forever consuming a
-- batch slot every 15 minutes.
--
-- The new triple `(unEnrichable, unEnrichableReason, unEnrichableCheckedAt)`
-- lets the backfill script (scripts/backfill-missing-mediaurls.ts) mark a row
-- as a permanent dead-end with an auditable reason and a timestamp, and the
-- enrich worker's WHERE clause adds `unEnrichable = false` so the row is
-- skipped without ever being claimed.
--
-- Why a composite index on (unEnrichable, enrichedAt)
-- ─────────────────────────────────────────────────
-- The worker's hot query is
--   WHERE unEnrichable = false AND enrichedAt IS NULL
-- A standalone btree on `unEnrichable` alone would degenerate to a sequential
-- scan once most rows are FALSE (which is the steady state). The composite
-- index lets Postgres seek directly to the partition we care about
-- (unEnrichable = false) and then range-scan the small slice of enrichedAt IS
-- NULL inside it.
--
-- Additive + drift-safe
-- ─────────────────────
-- Every column is nullable (or has a default) and the index is `IF NOT EXISTS`,
-- so a partially-applied migration cleanly resumes. Wrapped in BEGIN/COMMIT
-- so a mid-transaction failure rolls back atomically.

BEGIN;

ALTER TABLE "PublicCreatorVideo"
  ADD COLUMN IF NOT EXISTS "unEnrichable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "unEnrichableReason" TEXT,
  ADD COLUMN IF NOT EXISTS "unEnrichableCheckedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "PublicCreatorVideo_unEnrichable_enrichedAt_idx"
  ON "PublicCreatorVideo"("unEnrichable", "enrichedAt");

ALTER TABLE "TrendVideo"
  ADD COLUMN IF NOT EXISTS "unEnrichable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "unEnrichableReason" TEXT,
  ADD COLUMN IF NOT EXISTS "unEnrichableCheckedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "TrendVideo_unEnrichable_enrichedAt_idx"
  ON "TrendVideo"("unEnrichable", "enrichedAt");

COMMIT;
