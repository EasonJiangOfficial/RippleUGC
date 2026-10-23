-- Preserve folder identities, credentials, settings, cursors and import history.
-- Phase 1 deliberately KEEPS DriveWatchFolder_campaignId_key. Old Prisma
-- clients still use campaignId upserts during the rolling release. Drop it
-- only in a separately reviewed phase-2 migration after all old clients drain.
CREATE INDEX "DriveWatchFolder_campaignId_idx" ON "DriveWatchFolder"("campaignId");
CREATE UNIQUE INDEX "DriveWatchFolder_campaignId_folderId_key" ON "DriveWatchFolder"("campaignId", "folderId");
ALTER TABLE "ScheduledPost" ADD COLUMN "driveWatchFolderId" TEXT;
-- Existing queued rows belong to the sole pre-migration folder's queue. This
-- also preserves videoless planner slots when two deals are later consolidated.
UPDATE "ScheduledPost" p SET "driveWatchFolderId" = f.id
FROM "DriveWatchFolder" f WHERE p."campaignId" = f."campaignId" AND p."userId" = f."userId";
