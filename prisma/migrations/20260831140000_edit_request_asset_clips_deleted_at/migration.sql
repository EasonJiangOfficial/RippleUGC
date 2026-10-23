-- Raw-clip retention (owner ruling 2026-08-31): the second half of the sweep.
-- `20260831130000_video_clips_deleted_at` covered the FINISHED cut; this covers
-- the raw clips a creator hands an editor, which are numerous and large.
--
-- Stamped by worker/clip-retention-sweep.ts when the asset's S3 object is
-- deleted. NULL = the object is still there, which is the honest value for
-- every existing row. Additive, nullable, no default and no backfill, so it
-- cannot fail on apply and no existing row changes meaning.
ALTER TABLE "EditRequestAsset" ADD COLUMN IF NOT EXISTS "clipsDeletedAt" TIMESTAMP(3);
