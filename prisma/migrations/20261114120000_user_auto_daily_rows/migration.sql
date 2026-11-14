-- "Auto-add rows from my daily target" (owner 2026-11-14): the creator's
-- Settings switch for whether ensureDailyRows creates empty template rows from
-- a deal's daily target. Additive only: one defaulted boolean (true = today's
-- behaviour), no backfill, no index, IF NOT EXISTS so a replay succeeds.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "autoDailyRowsEnabled" BOOLEAN NOT NULL DEFAULT true;
