-- Sync health per connected account (lib/sync/sync-health.ts). Additive only:
-- four nullable columns and one counter with a default. No data rewrite, no index.
ALTER TABLE "ConnectedAccount"
  ADD COLUMN "syncOkAt" TIMESTAMP(3),
  ADD COLUMN "syncErrorAt" TIMESTAMP(3),
  ADD COLUMN "syncErrorKind" TEXT,
  ADD COLUMN "syncFailingSince" TIMESTAMP(3),
  ADD COLUMN "syncFailCount" INTEGER NOT NULL DEFAULT 0;
