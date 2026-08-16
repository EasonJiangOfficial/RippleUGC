-- Caption setting for the Google Drive auto-poster.
-- ADDITIVE: existing DriveWatchFolder rows get captionMode='filename' so
-- behavior stays the same until the user switches. customCaption stays NULL.
-- No drop, no rename, no index.

ALTER TABLE "DriveWatchFolder"
  ADD COLUMN "captionMode" TEXT NOT NULL DEFAULT 'filename',
  ADD COLUMN "customCaption" TEXT;
