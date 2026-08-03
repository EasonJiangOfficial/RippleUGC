-- Lesson video transcoding — serve students a web-sane rendition, keep the original.
--
-- Both columns are NULLABLE with NO DEFAULT, deliberately.
--
-- `videoTranscodeStatus` has no default because NULL is the only honest value for
-- the ~every existing row: those lessons were never considered by a transcoder.
-- Defaulting them to 'PENDING' would claim a job is queued for every historical
-- lesson (none is — nothing enqueues on a migration), and defaulting to 'SKIPPED'
-- would claim we probed them and found nothing to do (we did not). NULL reads as
-- "never considered", which is exactly what the backfill script
-- (scripts/enqueue-lesson-transcodes.ts) selects on.
--
-- `videoRenditionPath` NULL means "serve the original", which is the pre-migration
-- behaviour byte for byte — so this migration alone changes nothing observable.
--
-- No backfill here. Transcoding existing lessons is a metered CPU + storage
-- operation on production objects and is left for the owner to trigger explicitly.
ALTER TABLE "Lesson" ADD COLUMN "videoRenditionPath" TEXT;

CREATE TYPE "LessonTranscodeStatus" AS ENUM ('PENDING', 'RUNNING', 'READY', 'FAILED', 'SKIPPED');

ALTER TABLE "Lesson" ADD COLUMN "videoTranscodeStatus" "LessonTranscodeStatus";
