-- Two owner asks, one migration (2026-08-18).
--
--  1. "have auto editing as a toggle thats on by defualt, if they turn it off
--     uploading clips disapears"  → User.autoEditingEnabled
--  2. "when the editor gets done and attaches it on their end it should show up
--     on the creator's end"       → ScheduledPost.editedVideoId / editorDeliveredAt
--
-- STRICTLY ADDITIVE. Nothing is dropped, renamed, retyped or truncated:
--   * one new NOT NULL boolean column WITH A DEFAULT (so every pre-existing
--     User row reads `true`, which is exactly the behaviour shipped today —
--     no backfill, no behaviour change for anyone who never opens the toggle),
--   * two new NULLABLE columns on ScheduledPost (null = nothing delivered,
--     which is true of every pre-existing row),
--   * one nullable FK with ON DELETE SET NULL — deleting the delivered Video
--     clears the pointer, it never cascades a post away,
--   * one secondary index.
--
-- The Prisma-level relation NAMES added alongside this ("ScheduledPostVideo",
-- "ScheduledPostEditedVideo") disambiguate two FKs to the same model. They are
-- a Prisma concept only and emit no SQL — the existing `videoId` FK is
-- untouched.
--
-- WRITTEN, NOT APPLIED — deploy is out-of-band (see prisma/migrations/README.md).

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "autoEditingEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "ScheduledPost" ADD COLUMN     "editedVideoId" TEXT,
ADD COLUMN     "editorDeliveredAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "ScheduledPost_editedVideoId_idx" ON "ScheduledPost"("editedVideoId");

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_editedVideoId_fkey" FOREIGN KEY ("editedVideoId") REFERENCES "Video"("id") ON DELETE SET NULL ON UPDATE CASCADE;
