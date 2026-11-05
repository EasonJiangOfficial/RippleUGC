-- Sync health per connected account (lib/sync/sync-health.ts). Additive only:
-- four nullable columns and one counter with a default. No data rewrite, no index.
-- ADD COLUMN takes ACCESS EXCLUSIVE on a hot table: give up after 5 s rather
-- than queue every ConnectedAccount read behind it (the build fails and retries).
SET lock_timeout = '5s';
ALTER TABLE "ConnectedAccount"
  ADD COLUMN "syncOkAt" TIMESTAMP(3),
  ADD COLUMN "syncErrorAt" TIMESTAMP(3),
  ADD COLUMN "syncErrorKind" TEXT,
  ADD COLUMN "syncFailingSince" TIMESTAMP(3),
  ADD COLUMN "syncFailCount" INTEGER NOT NULL DEFAULT 0;
