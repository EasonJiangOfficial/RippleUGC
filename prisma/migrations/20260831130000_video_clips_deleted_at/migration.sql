-- Clip retention (owner ruling 2026-08-31): the sweep stamps this when it
-- deletes the video's bytes from S3. NULL = the object is still there, which
-- is the honest value for every existing row.
ALTER TABLE "Video" ADD COLUMN "clipsDeletedAt" TIMESTAMP(3);
