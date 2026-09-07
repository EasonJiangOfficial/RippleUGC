-- Persist forward progress even when a bounded account-import pass stops midway.
ALTER TABLE "SwelloCreatorMapping" ADD COLUMN "lastSyncedAccountId" INTEGER;
ALTER TABLE "SwelloCreatorMapping" ADD CONSTRAINT "SwelloCreatorMapping_cursor_positive" CHECK ("lastSyncedAccountId" IS NULL OR "lastSyncedAccountId" > 0);
