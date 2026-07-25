-- Lazy playback mirror for inspiration videos.
--
-- Adds the S3 object key of our own durable copy of a video's bytes, plus the
-- success/failure timestamps that drive the enqueue cooldown. All three columns
-- are nullable with no default, so this is an ADDITIVE, non-blocking change:
-- Postgres 11+ adds a nullable column without rewriting the table, and every
-- pre-existing row simply reads as "never mirrored" (fail-open — the first play
-- resolves exactly as it does today and enqueues the mirror).
--
-- Written ONLY by worker/video-mirror.ts. See
-- lib/inspiration/video-mirror.ts's module doc and
-- PublicCreatorVideo.mirroredVideoKey in prisma/schema.prisma.

ALTER TABLE "PublicCreatorVideo"
  ADD COLUMN "mirroredVideoKey" TEXT,
  ADD COLUMN "mirroredVideoAt" TIMESTAMP(3),
  ADD COLUMN "videoMirrorAttemptedAt" TIMESTAMP(3);

ALTER TABLE "TrendVideo"
  ADD COLUMN "mirroredVideoKey" TEXT,
  ADD COLUMN "mirroredVideoAt" TIMESTAMP(3),
  ADD COLUMN "videoMirrorAttemptedAt" TIMESTAMP(3);

ALTER TABLE "TrendingFormatExampleVideo"
  ADD COLUMN "mirroredVideoKey" TEXT,
  ADD COLUMN "mirroredVideoAt" TIMESTAMP(3),
  ADD COLUMN "videoMirrorAttemptedAt" TIMESTAMP(3);
