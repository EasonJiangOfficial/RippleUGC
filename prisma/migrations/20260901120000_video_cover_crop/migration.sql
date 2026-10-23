-- Video.coverCrop — how the creator framed their chosen cover.
--
-- ADDITIVE and NULLABLE, with NO default and NO backfill, exactly like
-- 20260831120000_video_cover_image before it. NULL is "no crop", which is what
-- every existing row means and is byte-identical to the framing those covers
-- already publish with, so no live scheduled post changes behaviour.
ALTER TABLE "Video" ADD COLUMN "coverCrop" JSONB;
