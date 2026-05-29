-- Add per-platform posting defaults to DriveWatchFolder so the Drive
-- watch worker and the BatchDriveModal batch-import path can create
-- PostTarget rows with the YouTube/TikTok settings the publish worker
-- requires (the COPPA made-for-kids guard and the TikTok privacy guard).
--
-- YouTube fields: all nullable so existing rows are not invalidated.
-- The worker applies a safe default (public / Entertainment / NOT
-- made-for-kids) only when the folder has been explicitly configured.
-- Folders without a youtubePrivacy value will skip YouTube targets at
-- import time rather than silently creating unpublishable rows.
--
-- TikTok fields: tiktokPrivacyLevel nullable; boolean flags default OFF
-- matching the PostTarget schema convention.

ALTER TABLE "DriveWatchFolder"
  ADD COLUMN "youtubePrivacy"      TEXT,
  ADD COLUMN "youtubeCategoryId"   TEXT,
  ADD COLUMN "youtubeMadeForKids"  BOOLEAN,
  ADD COLUMN "tiktokPrivacyLevel"  TEXT,
  ADD COLUMN "tiktokAllowComment"  BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "tiktokAllowDuet"     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "tiktokAllowStitch"   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "tiktokIsBrandOrganic"   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "tiktokIsBrandedContent" BOOLEAN NOT NULL DEFAULT false;
