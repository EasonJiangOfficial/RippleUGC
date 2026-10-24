-- "Require approval by default" (owner 2026-10-23): the creator's Settings
-- switch for whether a NEW post starts with Require approval on. Additive only:
-- one defaulted boolean (false = today's behaviour), no backfill, no index,
-- IF NOT EXISTS so a replay in any order succeeds.

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "requireApprovalByDefault" BOOLEAN NOT NULL DEFAULT false;
